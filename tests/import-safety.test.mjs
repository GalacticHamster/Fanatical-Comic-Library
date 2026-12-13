import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import test from 'node:test';
const purchaseModules=['purchase-snapshot.js', 'purchase-transfer.js', 'purchase-sync.js', 'purchase-adapters.js'].map(file=>fs.readFileSync(new URL('../src/'+file,import.meta.url),'utf8')).join('\n');
const dispatch=(listeners,message,sender,respond)=>{for(const fn of listeners)if(fn(message,sender,respond)===true)return;respond(null);};
import { safeId, validateScanResult, createSyncStore, mergeLibraryItems, createLibraryBackup, createTitleCatalog, createTitleCatalogCsv, orderNavigationUrl, checkedOrderNavigation, localKeyReminders } from '../src/library-data.mjs';

import {quotaProduct,quotaBaseline,quotaProtectedFields} from './fixtures/storage-quota.mjs';
import {importFanaticalOrdersInPage} from '../src/order-importer.mjs';
import {prepareWorker,workerSourceURL} from './helpers/worker-runtime.mjs';

const workerRuntime = await prepareWorker({url:workerSourceURL()});
const orderId = 'order-123456';
const fingerprint = (id) => createHash('sha256').update(id).digest('hex');
const detail = { _id: orderId, status: 'COMPLETE', items: [{ _id: 'bundle-123456', name: 'Bundle', bundles: [{ games: [{ _id: 'product-123456', name: 'New purchase', type: 'game' }] }] }] };
const summary = { _id: orderId, status: 'COMPLETE', items: [{ name: 'Bundle', bundles: [{ games: [{ name: 'New purchase' }] }] }] };
const previous = { fanaticalLibraryItems: [{ source: 'fanatical', sourceItemId: 'product-654321', title: 'Previously imported', mediaType: 'game', bundle: { sourceItemId: 'bundle-654321', title: 'Previous bundle' } }], fanaticalImportSummary: { importedAt: 'previous', scanMode: 'full' }, fanaticalScannedOrderFingerprints: [] };

test('guarded worker strips unexpected rejected fields before atomic persistence and backup',async()=>{
  const acquired=harness();assert((await acquired.send(true)).ok);
  const raw=structuredClone(acquired.receipts[0]);
  const rejected={sourceItemId:'synthetic-rejected',title:'Synthetic promotion',reason:'Promotional',bundle:{sourceItemId:'synthetic-bundle',title:'Synthetic bundle'}};
  raw.rejectedPurchaseItems=[{...rejected,key:'SYNTHETIC_SENTINEL',rawResponse:{token:'SYNTHETIC_SENTINEL'},bundle:{...rejected.bundle,credentials:{token:'SYNTHETIC_SENTINEL'}}}];
  const run=harness({scriptResult:()=>[{result:structuredClone(raw)}],initial:{mediaTypeOverrides:{'product-654321':'comic'}}});
  const reply=await run.send(true);assert(reply.ok,reply.error);
  assert.deepEqual(run.stored.rejectedPurchaseItems,[rejected]);
  assert.deepEqual(run.stored.mediaTypeOverrides,run.before.mediaTypeOverrides);
  assert([...run.stored.fanaticalLibraryItems,...(run.stored.fanaticalHistoricalItems??[]).map(entry=>entry.item)].some(item=>item.sourceItemId==='product-654321'));
  const backup=createLibraryBackup(run.stored.fanaticalLibraryItems,null,undefined,'fixture',[],[],run.stored.fanaticalHistoricalItems??[],run.stored.mediaTypeOverrides,run.stored.rejectedPurchaseItems);
  assert(!JSON.stringify([run.stored,backup]).includes('SYNTHETIC_SENTINEL'));
  const invalid=structuredClone(raw);invalid.rejectedPurchaseItems[0].bundle.title={token:'SYNTHETIC_SENTINEL'};
  const failed=harness({scriptResult:()=>[{result:invalid}]});assert.equal((await failed.send(true)).ok,false);
  for(const key of ['fanaticalLibraryItems','fanaticalImportSummary','fanaticalScannedOrderFingerprints'])assert.deepEqual(failed.stored[key],failed.before[key]);
});

test('sparse COMPLETE summary recovers through actual detail/worker/writer, retries failed evidence and never duplicates purchases',async()=>{
 const games=Array.from({length:47},(_,i)=>({_id:'synthetic-product-'+i,name:'Synthetic '+i,type:'book'})),good={...detail,items:[{...detail.items[0],bundles:[{games}]}]},sparse={_id:'synthetic-recovery-order',status:'COMPLETE',items:[{name:'Synthetic selection',bundles:[]}]};
 const list=[good,sparse],details={[orderId]:good,[sparse._id]:{...sparse}},run=harness({list,details,initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});
 const first=await run.send(true);assert(first.ok,first.error);assert.equal(first.summary.verifiedPurchasesSaved,1);assert.equal(first.summary.scanDiagnostic.verifiedProductRecordsSaved,47);assert.equal(first.summary.unresolvedOrders,1);assert.equal(first.summary.scanDiagnostic.compatibility.summaryRecovery.unresolved,1);assert.equal(first.summary.scanDiagnostic.compatibility.counts.detailStructure,1);assert.equal(run.stored.fanaticalLibraryItems.length,47);assert.equal(run.stored.fanaticalImportSummary,null);
 details[sparse._id]={_id:sparse._id,status:'COMPLETE',date:'2026-11-09',items:[{_id:'synthetic-recovery-bundle',name:'Synthetic selection',bundles:[{games:[{_id:'synthetic-recovery-product',name:'Selected game',type:'game'}]}]}]};
 await new Promise(r=>setImmediate(r));run.paths.length=0;const recovered=await run.send(false);assert(recovered.ok,recovered.error);assert.equal(recovered.summary.scanDiagnostic.compatibility.summaryRecovery.recovered,1);assert.equal(recovered.summary.ordersScanned,1);assert.equal(run.paths.length,2);assert.equal(run.stored.fanaticalLibraryItems.length,48);assert.equal(recovered.summary.scanDiagnostic.completeCheckpointAdvanced,true);
 const saved=structuredClone(run.stored.fanaticalLibraryItems);await new Promise(r=>setImmediate(r));run.paths.length=0;const repeated=await run.send(false);assert(repeated.ok,repeated.error);assert.equal(repeated.summary.ordersScanned,1,'sparse known summaries still require detail evidence');assert.equal(run.paths.length,2);assert.deepEqual(run.stored.fanaticalLibraryItems,saved);assert(!JSON.stringify(run.stored).includes('summaryRecovery'));
});

test('two orders with 47 verified products and an invalid bundle export bounded structure without granting catalog ownership',async()=>{
  const games=Array.from({length:47},(_,i)=>({_id:'synthetic-product-'+i,name:'Synthetic '+i,type:'book'}));
  const good={...detail,items:[{...detail.items[0],bundles:[{games}]}]},bad={_id:'synthetic-unresolved-order',status:'COMPLETE',items:[{_id:'PRIVATE_ID',name:'Synthetic selection',bundles:[],products:[{_id:'PRIVATE_ID',name:'PRIVATE_TITLE',token:'PRIVATE_TOKEN'}],tiers:[{quantity:2}]}]};
  const list=[good,bad],details={[orderId]:good,[bad._id]:bad},run=harness({list,details,initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});
  const reply=await run.send(true);assert(reply.ok,reply.error);const d=reply.summary.scanDiagnostic;
  assert.equal(d.purchaseRecordsRecognized,2);assert.equal(d.detailsParsed,1);assert.equal(d.verifiedProductRecordsSaved,47);assert.equal(d.unresolvedOrders,1);assert.equal(d.compatibility.counts.invalidBundles,1);
  const shape=d.compatibility.bundleShapes.records[0];assert.equal(shape.reason,'empty-array');assert.equal(shape.bundlesType,'array');assert.equal(shape.parentProducts,'array');assert.equal(shape.parentTiers,'array');assert(!/PRIVATE/.test(JSON.stringify(d)));assert.equal(run.stored.fanaticalLibraryItems.length,47);assert(!JSON.stringify(run.stored).includes('bundleShapes'));assert(!d.completeCheckpointAdvanced);
  // A parent-level catalog corroborates nothing, so Quick does not request that detail.
  await new Promise(r=>setImmediate(r));const quick=await run.send(false);assert.equal(quick.summary.scanDiagnostic.compatibility.counts.scheduled,0);assert.equal(quick.summary.scanDiagnostic.compatibility.counts.knownSkipped,1);assert.equal(quick.summary.scanDiagnostic.partialPurchasesSaved,0);assert.equal(quick.summary.scanDiagnostic.compatibility.bundleShapes.records[0].reason,'empty-array');assert.equal(run.stored.fanaticalLibraryItems.length,47);
  // A later *known, valid* purchase representation can be retried; the unknown
  // public selection pool above must never be imported as purchased products.
  bad.items=[{...detail.items[0],bundles:[{games:[{_id:'synthetic-recovered-product',name:'Recovered selection',type:'game'}]}]}];
  await new Promise(r=>setImmediate(r));const repaired=await run.send(false);assert(repaired.ok,repaired.error);assert.equal(repaired.summary.ordersScanned,1);assert.equal(run.stored.fanaticalLibraryItems.length,48);assert(!repaired.summary.scanDiagnostic.compatibility.bundleShapes);assert.equal(repaired.summary.scanDiagnostic.discoveryComplete,true);
});

test('mixed summary failures take precedence over unverified coverage without changing purchase or retry authority',async()=>{
  const unknown={...structuredClone(summary),_id:'unknown-order',status:'PRIVATE_UNKNOWN_STATUS'},missing={...structuredClone(summary),_id:'missing-order',items:null};
  const run=harness({list:[summary,unknown,missing]}),reply=await run.send(true),d=reply.summary.scanDiagnostic;
  assert(reply.ok,reply.error);assert.equal(d.code,'summaries-unreadable');assert.equal(d.stage,'summaries');assert.equal(d.compatibility.counts.unsupportedStatus,1);assert.equal(d.compatibility.counts.missingItems,1);assert.equal(d.compatibility.counts.scheduled,1);
  assert.deepEqual(structuredClone(d.failures.map(f=>f.code)),['summaries-unreadable']);assert.equal(d.verifiedPurchasesSaved,1);assert.equal(d.unresolvedOrders,2);assert(!d.completeCheckpointAdvanced);assert(!/PRIVATE|unknown-order|missing-order/.test(JSON.stringify(d)));
  assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints,[fingerprint(orderId)]);
  assert(!JSON.stringify(run.stored.fanaticalLibraryItems).includes('compatibility'),'diagnostics do not become purchase data');
  await new Promise(r=>setImmediate(r));const quick=await run.send(false);assert.equal(quick.summary.scanDiagnostic.compatibility.counts.knownSkipped,1);assert.equal(quick.summary.scanDiagnostic.compatibility.counts.scheduled,0);assert.equal(quick.summary.unresolvedOrders,2);
});

test('FAN failure-report boundary drops injected compatibility fields and retains safe counts only',async()=>{
 const good=harness(),saved=await good.send(true),clean=saved.summary.scanDiagnostic.compatibility;
 assert(clean);for(const mutate of [c=>c.raw='PRIVATE_ORDER',c=>c.counts.raw='PRIVATE_STATUS',c=>c.counts.scheduled=-1]){
  const compatibility=structuredClone(clean);mutate(compatibility);
  const run=harness({scriptResult:()=>[{result:{fanaticalImportFailure:1,code:'page-exception',diagnostic:{stage:'details',compatibility}}}]}),reply=await run.send(true);
  assert(!reply.ok);assert(!reply.scanDiagnostic.compatibility);assert(!/PRIVATE/.test(JSON.stringify(reply)));assert.deepEqual(run.stored.fanaticalLibraryItems,run.before.fanaticalLibraryItems);
 }
});

test('headerless one-order 47-product acquisition finishes with valid complete coverage and Quick remains incremental',async()=>{
  const games=Array.from({length:47},(_,i)=>({_id:'synthetic-product-'+i,name:'Synthetic book '+i,type:'book'}));
  const oneDetail={...detail,items:[{...detail.items[0],bundles:[{games}]}]},oneSummary={...summary,items:[{name:'Bundle',bundles:[{games:games.map(({name})=>({name}))}]}]};
  const headers={},run=harness({partial:true,headers,list:[oneSummary],details:{[orderId]:oneDetail},initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});
  const first=await run.send(false);assert.equal(first.ok,true,first.error);assert.equal(first.summary.acquisitionComplete,true);
  assert.equal(first.summary.verifiedPurchasesSaved,1);assert.equal(first.summary.addedProducts,47);assert.equal(run.stored.fanaticalLibraryItems.length,47);
  assert.equal(first.summary.outcome,'complete');assert.equal(first.summary.coverage.complete,true);assert(run.stored.fanaticalImportSummary);
  assert.equal(first.summary.completeCheckpointAdvanced,true);assert.equal(first.summary.scanDiagnostic.acquisitionComplete,true);
  assert.deepEqual(structuredClone(first.summary.scanDiagnostic.listingEvidence),{arrayPages:1,objectPages:0,otherPages:0,headersReadablePages:1,linkHeaderPages:0,totalCountHeaderPages:0,contentRangeHeaderPages:0,nextReferencePages:0});
  const snapshot=structuredClone(run.stored.fanaticalLibraryItems);run.paths.length=0;await new Promise(r=>setImmediate(r));
  const quick=await run.send(false);assert.equal(quick.ok,true,quick.error);assert.equal(quick.summary.scanMode,'quick');assert.equal(quick.summary.ordersScanned,0);assert.equal(quick.summary.acquisitionComplete,true);
  assert.equal(run.paths.length,1);assert.deepEqual(run.stored.fanaticalLibraryItems,snapshot);assert(run.stored.fanaticalImportSummary);
  await new Promise(r=>setImmediate(r));const full=await run.send(true);assert.equal(full.summary.acquisitionComplete,true);assert.equal(full.summary.ordersScanned,1);assert.deepEqual(run.stored.fanaticalLibraryItems,snapshot);
  headers['x-total-count']='1';await new Promise(r=>setImmediate(r));
  const covered=await run.send(true);assert.equal(covered.summary.outcome,'complete');assert.equal(covered.summary.completeCheckpointAdvanced,true);assert.equal(run.stored.fanaticalImportSummary.coverage.complete,true);assert.deepEqual(run.stored.fanaticalLibraryItems,snapshot);
});

test('headerless Full remains additive across repeat, Quick, empty response and backup; explicit coverage alone can retire a product',async()=>{
  let rows=[summary],headers={};
  const initial={mediaTypeOverrides:{'product-654321':'comic'},fanaticalLibraryItems:previous.fanaticalLibraryItems.map(item=>({...item,purchaseDate:'2020-01-02T00:00:00.000Z'}))};
  const run=harness({initial,respond:async path=>({status:200,headers,data:path==='/api/user/orders'?rows:detail})});
  for(const full of [true,true,false]){
    const reply=await run.send(full);assert(reply.ok,reply.error);assert.equal(reply.summary.acquisitionComplete,true);assert.equal(reply.summary.ownedLeafProducts,2);
    assert.equal(reply.summary.scanDiagnostic.terminalVerified,false);
    const old=run.stored.fanaticalLibraryItems.find(item=>item.sourceItemId==='product-654321');assert(old);assert.equal(old.manualMediaType,'comic');assert.equal(old.purchaseDate,'2020-01-02T00:00:00.000Z');
    assert.equal(run.stored.fanaticalHistoricalItems.length,0);assert.deepEqual(run.stored.mediaTypeOverrides,initial.mediaTypeOverrides);
    await new Promise(resolve=>setImmediate(resolve));
  }
  const baseline=structuredClone(run.stored);rows=[];
  const empty=await run.send(true);assert(empty.ok,empty.error);assert.equal(empty.summary.acquisitionComplete,false);
  for(const key of ['fanaticalLibraryItems','fanaticalHistoricalItems','fanaticalScannedOrderFingerprints','fanaticalImportSummary','mediaTypeOverrides'])assert.deepEqual(run.stored[key],baseline[key]);
  const backup=createLibraryBackup(run.stored.fanaticalLibraryItems,run.stored.fanaticalImportSummary,undefined,'fixture',[],[],run.stored.fanaticalHistoricalItems,run.stored.mediaTypeOverrides);
  assert.equal(backup.items.length,2);assert.equal(backup.items.find(item=>item.sourceItemId==='product-654321').purchaseDate,'2020-01-02T00:00:00.000Z');
  rows=[summary];headers={'x-total-count':'1'};await new Promise(resolve=>setImmediate(resolve));
  const reconciled=await run.send(true);assert(reconciled.ok,reconciled.error);assert.equal(reconciled.summary.scanDiagnostic.terminalVerified,true);assert.equal(run.stored.fanaticalLibraryItems.length,1);assert.equal(run.stored.fanaticalHistoricalItems[0].item.sourceItemId,'product-654321');
  const covered=structuredClone(run.stored.fanaticalImportSummary);headers={};await new Promise(resolve=>setImmediate(resolve));
  assert((await run.send(false)).ok);assert.deepEqual(run.stored.fanaticalImportSummary,covered,'A headerless Quick cannot overwrite independent coverage');
});

test('writer refuses a headerless replacement even if the worker loses its additive merge',async()=>{
  const source=fs.readFileSync(workerSourceURL(),'utf8'),changed=source.replace("const merged = fullScan && projected.coverage.paginationEvidence !== 'array-only' ? new Map() : existing;",'const merged = fullScan ? new Map() : existing;');
  assert.notEqual(changed,source);
  const runtime=await prepareWorker({url:workerSourceURL(),source:changed}),run=harness({runtime});
  await assert.rejects(run.scan(true),/headerless acquisition cannot replace earlier purchases/);
  for(const key of ['fanaticalLibraryItems','fanaticalHistoricalItems','fanaticalImportSummary','fanaticalScannedOrderFingerprints','mediaTypeOverrides'])assert.deepEqual(run.stored[key],run.before[key]);
});

test('acquisition success is separate from total/range/link coverage and genuine interrupted discovery',async()=>{
  for(const headers of [{},{'x-total-count':'1'},{'content-range':'orders 0-0/1'},{'x-total-count':'2'}]){
    const run=harness({partial:true,headers}),reply=await run.send(true);assert.equal(reply.ok,true,reply.error);
    const missing=headers['x-total-count']==='2',complete=!missing;
    assert.equal(reply.summary.acquisitionComplete,!missing);assert.equal(reply.summary.completeCheckpointAdvanced,complete);
    assert.equal(reply.summary.outcome,complete?'complete':'partial-discovery');
    assert.equal(run.stored.fanaticalLibraryItems.length,complete&&Object.keys(headers).length?1:2);
    assert.equal(run.stored.fanaticalImportSummary.importedAt==='previous',!complete);
  }
  const bad=harness({partial:true,list:[{...summary,items:[]}]});const reply=await bad.send();assert.equal(reply.ok,true);assert.equal(reply.summary.acquisitionComplete,false);assert.equal(reply.summary.unresolvedOrders,1);
  const preserved=harness({partial:true,known:[fingerprint(orderId)],initial:{fanaticalLibraryItems:previous.fanaticalLibraryItems.map(item=>({...item,purchaseDate:null}))}}),snapshot=structuredClone(preserved.before);
  const quick=await preserved.send(false);assert.equal(quick.summary.acquisitionComplete,true);assert.equal(quick.summary.scanMode,'quick');assert.equal(preserved.stored.fanaticalImportSummary.scanMode,'quick');assert.deepEqual(preserved.stored.fanaticalLibraryItems,snapshot.fanaticalLibraryItems);
});

test('listing diagnostics export shape/header counts only and a supplied acquisition flag cannot establish success',async()=>{
  const run=harness({partial:true}),reply=await run.send();assert.equal(reply.ok,true);
  const receipt=structuredClone(run.receipts.at(-1));receipt.acquisitionComplete=false;
  assert.equal(validateScanResult(receipt,{fullScan:true}).acquisitionComplete,true,'Acquisition status must be derived from validated evidence');
  receipt.outcome='partial-discovery';receipt.coverage.complete=false;receipt.coverage.discoveryComplete=false;receipt.failures.push({code:'pagination-missing-next',stage:'listing',count:1});receipt.acquisitionComplete=true;
  assert.equal(validateScanResult(receipt,{fullScan:true}).acquisitionComplete,false);
  receipt.coverage.listingEvidence.headersReadablePages=1001;assert.throws(()=>validateScanResult(receipt,{fullScan:true}));
  const object=harness({partial:true,list:{orders:[summary],email:'PRIVATE@example.test'}}),failure=await object.send();
  assert.equal(failure.ok,false);assert.equal(failure.scanDiagnostic.listingEvidence.objectPages,1);assert(!JSON.stringify(failure).includes('PRIVATE'));assert.deepEqual(object.stored.fanaticalLibraryItems,object.before.fanaticalLibraryItems);
});

test('partial pilot saves 499 independently verified orders and retries the malformed order',async()=>{
  const history=longHistory(500,20);history.orders[211].detail.items[0].bundles[0].games[0]._id='bad';
  const run=harness({...history,partial:true}),before=structuredClone(run.before),reply=await run.send(true);
  assert.equal(reply.ok,true,reply.error);assert.equal(reply.summary.outcome,'partial-extraction');
  assert.equal(reply.summary.verifiedPurchasesSaved,499);assert.equal(reply.summary.unresolvedOrders,1);
  assert.equal(run.stored.fanaticalLibraryItems.length,500);
  assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,499);
  assert(!run.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(history.orders[211].summary._id)));
  assert.deepEqual(run.stored.fanaticalImportSummary,before.fanaticalImportSummary);
  assert.equal(run.stored.fanaticalLastScanAttempt.completeCheckpointAdvanced,false);
  history.orders[211].detail.items[0].bundles[0].games[0]._id='recovered-product';run.paths.length=0;await new Promise(r=>setImmediate(r));
  const next=await run.send(false);assert.equal(next.ok,true,next.error);assert.equal(next.summary.outcome,'complete');
  assert.equal(next.summary.ordersScanned,1);assert.equal(run.paths.filter(p=>p.includes('/orders/order-')).length,1);
  assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,500);
});

test('partial pilot saves verified purchases before a missing next link without retiring unseen purchases',async()=>{
  const history=longHistory(160,40);const run=harness({partial:true,respond:async(path,options)=>{
    const reply=await history.respond(path,options);if(path==='/api/user/orders?page=3')delete reply.headers.link;return reply;
  }});
  const reply=await run.send(true);assert.equal(reply.ok,true,reply.error);assert.equal(reply.summary.outcome,'partial-discovery');
  assert.equal(reply.summary.verifiedPurchasesSaved,120);assert.equal(run.stored.fanaticalLibraryItems.length,121);
  assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);
  assert.equal(run.stored.fanaticalHistoricalItems?.length??0,0);assert.equal(run.stored.fanaticalLastScanAttempt.discoveryComplete,false);
});

test('partial pilot isolates malformed multi-product orders, unknown statuses and failed details',async()=>{
  for(const kind of ['malformed','status','request']){
    const history=longHistory(500,25),bad=history.orders[211];
    if(kind==='malformed')bad.detail.items[0].bundles[0].games.push({name:'Invalid second product'});
    if(kind==='status')bad.summary.status='UNRECOGNIZED';
    const clock=retryClock(),run=harness({...clock,partial:true,respond:async(path,options)=>kind==='request'&&path.endsWith(bad.summary._id)?{status:503}:history.respond(path,options)});
    const reply=await run.send(true);assert.equal(reply.ok,true,reply.error);assert.equal(reply.summary.verifiedPurchasesSaved,499);assert.equal(reply.summary.unresolvedOrders,1);
    // A malformed second product leaves its verified sibling admissible; the order stays unresolved.
    assert.equal(run.stored.fanaticalLibraryItems.some(item=>item.sourceItemId===bad.detail.items[0].bundles[0].games[0]._id),kind==='malformed');
    assert.equal(reply.summary.scanDiagnostic.partialPurchasesSaved,kind==='malformed'?1:0);
    assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,499);assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);
  }
});

test('partial pilot retains old evidence, valid skip authority and corrections through repeated pagination failures and later Full',async()=>{
  for(const problem of ['later-request','loop','count']){
    const history=longHistory(120,40),clock=retryClock();let broken=true;
    const oldfp=fingerprint('unobserved-order');
    const run=harness({...clock,partial:true,known:[oldfp,fingerprint(history.orders[0].summary._id)],initial:{mediaTypeOverrides:{'product-000000':'comic'}},respond:async(path,options)=>{
      if(broken&&problem==='later-request'&&path.endsWith('page=3'))return {status:503};
      const r=await history.respond(path,options);
      if(broken&&path.endsWith('page=2')){
        if(problem==='loop')r.headers.link='<?page=2>; rel="next"';
        if(problem==='count')r.headers['x-total-count']='999';
      }
      return r;
    }});
    const one=await run.send(true);assert.equal(one.ok,true,one.error);assert.equal(one.summary.outcome,'partial-discovery');
    const items=structuredClone(run.stored.fanaticalLibraryItems),fingerprints=structuredClone(run.stored.fanaticalScannedOrderFingerprints);
    assert(fingerprints.includes(oldfp));assert.equal(items.find(i=>i.sourceItemId==='product-000000').manualMediaType,'comic');assert(items.some(i=>i.sourceItemId==='product-654321'));
    await new Promise(r=>setImmediate(r));const again=await run.send(true);assert.equal(again.ok,true,again.error);
    assert.deepEqual(run.stored.fanaticalLibraryItems,items);assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints,fingerprints);
    broken=false;await new Promise(r=>setImmediate(r));
    // The old unobserved order remains a conservative coverage warning until it
    // is actually listed again; it must never be silently dropped to go green.
    const stillPartial=await run.send(true);assert.equal(stillPartial.summary.outcome,'partial-discovery');
  }
  const history=longHistory(20,10);let broken=true;
  const run=harness({partial:true,initial:{fanaticalImportSummary:null},respond:async(path,options)=>{const r=await history.respond(path,options);if(broken&&path==='/api/user/orders')delete r.headers.link;return r;}});
  const first=await run.send(false);assert.equal(first.summary.scanMode,'full');assert.equal(run.stored.fanaticalImportSummary,null);assert.equal(run.stored.fanaticalLibraryItems.length,11);
  await new Promise(r=>setImmediate(r));const repeated=await run.send(false);assert.equal(repeated.summary.scanMode,'quick');assert.equal(repeated.summary.verifiedPurchasesSaved,0);
  broken=false;await new Promise(r=>setImmediate(r));const complete=await run.send(true);
  assert.equal(complete.ok,true,complete.error);assert.equal(complete.summary.outcome,'complete');assert.equal(run.stored.fanaticalImportSummary.scanMode,'full');assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,20);
  await new Promise(r=>setImmediate(r));assert.equal((await run.send(false)).summary.ordersScanned,0);
});

test('partial pilot rejects all evidence on account/session conflicts and atomic write failure',async()=>{
  for(const kind of ['identity','authentication','session','disk','stale']){
    const history=longHistory(30,10);history.orders[3].detail.items=[];
    let reads=0;
    const run=harness({partial:true,authRead:()=>kind==='session'&&++reads>1?'CHANGED':'SECRET-TOKEN',respond:async(path,options)=>{
      if(kind==='authentication'&&path.endsWith('order-000020'))return {status:403};
      if(kind==='identity'&&path.endsWith('order-000020'))return {status:200,data:{...history.orders[20].detail,_id:'another-order'}};
      if(kind==='stale'&&path.endsWith('order-000020'))await run.store('clear',[],'chrome-extension://'+'a'.repeat(32)+'/src/options.html');
      return history.respond(path,options);
    },onSet:async values=>{if(kind==='disk'&&Object.hasOwn(values,'fanaticalLibraryItems'))throw Error('Disk failed');}});
    const reply=await run.send(true);assert.equal(reply.ok,false,kind);
    if(kind==='stale')assert.equal(run.stored.fanaticalLibraryItems,undefined);
    else for(const key of ['fanaticalLibraryItems','fanaticalImportSummary','fanaticalScannedOrderFingerprints'])assert.deepEqual(run.stored[key],run.before[key],kind);
    assert(!JSON.stringify(reply).includes('SECRET-TOKEN'));
  }
});

test('partial pilot scales to 1000 and 5000 orders without marking unresolved orders processed',async()=>{
  for(const count of [1000,5000]){
    const history=longHistory(count,50);history.orders[count-1].detail.items=[];
    const run=harness({...history,partial:true});const reply=await run.send(true);
    assert.equal(reply.ok,true,reply.error);assert.equal(reply.summary.verifiedPurchasesSaved,count-1);assert.equal(reply.summary.unresolvedOrders,1);
    assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,count-1);assert.equal(run.maxActive,3);
  }
});

test('partial pilot snapshots stay additions-only and backups never restore partial skip authority',async()=>{
  const history=longHistory(3,3);history.orders[2].detail.items=[];const run=harness({...history,partial:true});
  assert.equal((await run.send(true)).ok,true);
  const accounts=await globalThis.GalacticPurchaseAdapters.accounts('fan',run.stored),snapshot=await globalThis.GalacticPurchaseAdapters.snapshot('fan',run.stored,accounts[0].accountRef);
  assert.equal(snapshot.completeness,'partial');assert.equal(snapshot.scope,'historical');assert(snapshot.limitations.some(s=>s.includes('Absence is not deletion')));
  const state={...run.stored,fanaticalProfileArchives:[]},a=await globalThis.GalacticPurchaseAdapters.snapshot('fan',state,accounts[0].accountRef);
  assert.deepEqual(snapshot.records,a.records);assert(!JSON.stringify(snapshot).includes('partialCheckpointVersion'));
  const backup=(await run.store('backup',[],'chrome-extension://'+'a'.repeat(32)+'/src/options.html')).result;
  assert(!JSON.stringify(backup).includes('partialCheckpointVersion'));
  backup.fanaticalLastScanAttempt=run.stored.fanaticalLastScanAttempt;backup.fanaticalScannedOrderFingerprints=run.stored.fanaticalScannedOrderFingerprints;
  assert.equal((await run.store('restore',[backup],'chrome-extension://'+'a'.repeat(32)+'/src/options.html')).ok,true);
  assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints,[]);assert.equal(run.stored.fanaticalLastScanAttempt,null);
});

test('partial pilot removes unresolved skip eligibility, preserves prior purchase evidence and validates receipts',async()=>{
  const history=longHistory(3,3),run=harness({...history,partial:true,initial:{mediaTypeOverrides:{'product-000001':'comic'}}});
  history.orders[0].detail.date='2015-03-02T00:00:00.000Z';history.orders[0].detail.items[0].bundles[0].games[0].language='en';
  assert.equal((await run.send(true)).ok,true);const baseline=structuredClone(run.stored.fanaticalImportSummary);
  delete history.orders[0].detail.date;delete history.orders[0].detail.items[0].bundles[0].games[0].language;
  history.orders[1].detail.items[0].bundles[0].games[0]._id='bad';await new Promise(r=>setImmediate(r));
  const partial=await run.send(true);assert.equal(partial.ok,true,partial.error);assert.equal(partial.summary.unresolvedOrders,1);
  assert(!run.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(history.orders[1].summary._id)));
  assert.equal(run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='product-000001').manualMediaType,'comic');assert.deepEqual(run.stored.fanaticalImportSummary,baseline);
  const retained=run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='product-000000');assert.equal(retained.purchaseDate,'2015-03-02T00:00:00.000Z');assert.equal(retained.purchaseOrigins[0].purchaseDate,retained.purchaseDate);assert.equal(retained.language,'en');
  const receipt=run.receipts.at(-1);assert.equal(validateScanResult(receipt,{fullScan:true,knownOrderFingerprints:[]}).outcome,'partial-extraction');
  for(const change of [r=>r.items[0].purchaseOrigins[0].purchaseRef='a'.repeat(64),r=>r.unresolvedOrderFingerprints=[],r=>r.verifiedOrderFingerprints.push('b'.repeat(64)),r=>r.outcome='complete',r=>r.failures[0].code='private-account']){
    const bad=structuredClone(receipt);change(bad);assert.throws(()=>validateScanResult(bad,{fullScan:true,knownOrderFingerprints:[]}));
  }
  history.orders[1].detail.items[0].bundles[0].games[0]._id='product-000001';await new Promise(r=>setImmediate(r));run.paths.length=0;
  const recovery=await run.send(false);assert.equal(recovery.summary.ordersScanned,1);assert.equal(recovery.summary.outcome,'complete');assert.equal(run.stored.fanaticalLibraryItems.length,3);
});

test('partial pilot complete first imports save one and 500 orders with normal successful checkpoints',async()=>{
  for(const count of [1,500]){
    const run=harness({...longHistory(count,20),partial:true,initial:{fanaticalImportSummary:null}}),reply=await run.send(false);
    assert.equal(reply.ok,true,reply.error);assert.equal(reply.summary.outcome,'complete');assert.equal(reply.summary.verifiedPurchasesSaved,count);assert.equal(reply.summary.scanMode,'full');
    assert.equal(run.stored.fanaticalLastScanAttempt.status,'complete');assert.equal(run.stored.fanaticalImportSummary.scanMode,'full');assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,count);
    assert.equal(reply.summary.scanDiagnostic.completeCheckpointAdvanced,true);
  }
});

test('partial pilot keeps account checkpoints isolated and rejects an unconfirmed account switch',async()=>{
  const history=longHistory(3,3);history.orders[2].detail.items=[];
  const oldFingerprint=fingerprint('old-account-order'),run=harness({...history,partial:true,known:[oldFingerprint]});
  const bad=await run.send(false,{profileLabel:'work',switchProfile:false});assert.equal(bad.ok,false);assert.equal(run.paths.length,0);assert.deepEqual(run.stored.fanaticalLibraryItems,run.before.fanaticalLibraryItems);
  await new Promise(r=>setImmediate(r));
  const good=await run.send(true,{profileLabel:'work',switchProfile:true});assert.equal(good.ok,true,good.error);
  assert.equal(run.stored.fanaticalProfileLabel,'work');assert.equal(run.stored.fanaticalLibraryItems.length,2);assert(!run.stored.fanaticalScannedOrderFingerprints.includes(oldFingerprint));
  const old=run.stored.fanaticalProfileArchives.find(a=>a.profileLabel==='fixture');assert.deepEqual(old.items,mergeLibraryItems(run.before.fanaticalLibraryItems));assert.deepEqual(old.localScanState.fingerprints,[oldFingerprint]);
  assert.notEqual(run.stored.fanaticalAccountId,run.before.fanaticalAccountId);assert.equal(run.stored.fanaticalImportSummary,null);
});

test('partial pilot empty/unsafe continuation receipts and incompatible companions never manufacture completeness',async()=>{
  const empty=harness({partial:true,list:[],headers:{'x-total-count':'0'},initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});assert.equal((await empty.send()).summary.outcome,'complete');
  const unknown=harness({partial:true,headers:{'x-total-count':'2'}});const reply=await unknown.send();assert.equal(reply.summary.outcome,'partial-discovery');assert.equal(unknown.stored.fanaticalLastScanAttempt.completeCheckpointAdvanced,false);
  const unsafe=harness({partial:true,headers:{link:'<https://other.example/api/user/orders?page=2>; rel="next"'}});const kept=await unsafe.send();assert.equal(kept.ok,true,kept.error);assert.equal(kept.summary.outcome,'partial-discovery');assert(unsafe.paths.every(path=>path.startsWith('/api/user/orders')));assert.equal(kept.summary.verifiedPurchasesSaved,1);
  const before=structuredClone(unsafe.stored);
  for(const version of [0,2])await assert.rejects(globalThis.FanaticalLibrary.testGalacticLink(async()=>({ok:true,apiVersion:version})),/version|compatible|verified|unavailable/i);
  await assert.rejects(globalThis.FanaticalLibrary.testGalacticLink(async()=>{throw Error('Missing receiver');}));
  assert.deepEqual(unsafe.stored,before);
});

test('partial pilot retains oversized duplicate-product history locally and refuses incompatible purchase-sharing protocols',async()=>{
  const history=longHistory(500,25);for(const order of history.orders)order.detail.items[0].bundles[0].games[0]._id='same-product';history.orders[499].detail.items=[];
  const run=harness({...history,partial:true});assert.equal((await run.send()).ok,true);
  const accounts=await GalacticPurchaseAdapters.accounts('fan',run.stored),data=await GalacticPurchaseAdapters.snapshot('fan',run.stored,accounts[0].accountRef);
  await import('../src/purchase-transfer.js');let sends=0,protocolVersion=0;
  const transfer=GalacticPurchaseTransfer.createService({runtime:{sendMessage:async()=>{sends++;return {ok:true,protocolVersion};}},snapshot:async()=>data});
  const before=structuredClone(run.stored);
  await assert.rejects(transfer.prepare('fanatical',accounts[0].accountRef,'synthetic-peer'),/chunk limit/);assert.equal(sends,0);
  for(const version of [0,2]){protocolVersion=version;await assert.rejects(transfer.request('synthetic-peer',{type:'GH_PURCHASE_ACCOUNTS',provider:'fanatical'}),/Incompatible purchase-sharing protocol/);}
  assert.deepEqual(run.stored,before);assert.equal(run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='same-product').purchaseOrigins.length,499);
});

test('partial pilot rejects disjoint account history and uses retained provenance only for attribution, never skip authority',async()=>{
  const history=longHistory(3,3);let foreign=false;
  const run=harness({partial:true,respond:async(path,options)=>{
    if(!foreign)return history.respond(path,options);
    if(path==='/api/user/orders')return {status:200,data:[{...summary,_id:'foreign-order'}],headers:{'x-total-count':'1'}};
    return {status:200,data:{...detail,_id:'foreign-order'}};
  }});
  assert.equal((await run.send(true)).ok,true);const baseline=structuredClone(run.stored);foreign=true;await new Promise(r=>setImmediate(r));
  const rejected=await run.send(true);assert.equal(rejected.ok,false);assert.equal(rejected.scanDiagnostic.code,'account-scope-conflict');
  for(const key of ['fanaticalLibraryItems','fanaticalHistoricalItems','fanaticalScannedOrderFingerprints','fanaticalImportSummary'])assert.deepEqual(run.stored[key],baseline[key]);
  foreign=false;run.stored.fanaticalScannedOrderFingerprints=[];run.stored.fanaticalImportSummary=null;await new Promise(r=>setImmediate(r));run.paths.length=0;
  const restored=await run.send(false);assert.equal(restored.ok,true,restored.error);assert.equal(restored.summary.ordersScanned,3);assert.equal(restored.summary.scanDiagnostic.accountAffinity,'saved-order-match');
  const legacy=harness({...history,partial:true});const guarded=await legacy.send(true,{confirmed:false,useSavedAccount:true});assert.equal(guarded.ok,false);assert.equal(guarded.scanDiagnostic.code,'account-attribution-required');assert.equal(legacy.paths.length,0);assert.deepEqual(legacy.stored.fanaticalLibraryItems,legacy.before.fanaticalLibraryItems);
});

test('full and incremental imports above 20 MiB retain account evidence and corrections when later writes fail', async () => {
  const list=[],details={},count=26000;
  for(let first=0;first<count;first+=25){
    const products=Array.from({length:25},(_,offset)=>quotaProduct(first+offset));
    const bundle=products[0].bundle,id=`quota-order-${first/25}`;
    const leaves=products.map(p=>({_id:p.sourceItemId,name:p.title,type:'book',slug:p.slug,authors:p.authors,language:p.language,edition:p.edition,series:p.series,volume:p.volume,formats:p.formats,drm:p.drm,platforms:p.platforms}));
    details[id]={_id:id,status:'COMPLETE',date:'2026-01-15T12:00:00.000Z',items:[{_id:bundle.sourceItemId,name:bundle.title,slug:bundle.slug,bundles:[{games:leaves}]}]};
    list.push({_id:id,status:'COMPLETE',items:[{name:bundle.title,bundles:[{games:leaves.map(p=>({name:p.name}))}]}]});
  }
  let failure='';
  const initial=quotaBaseline();initial.fanaticalLibraryItems[0].purchaseOrigins[0].purchaseRef=fingerprint('quota-order-0');
  const run=harness({list,details,respond:async path=>({status:200,headers:{'x-total-count':String(list.length)},data:path==='/api/user/orders'?list:details[path.split('/').at(-1)]}),initial,onSet:async values=>{if(failure&&Object.hasOwn(values,'fanaticalLibraryItems'))throw Error(failure);}});
  assert.equal((await run.send(true)).ok,true);
  assert.ok(Buffer.byteLength(JSON.stringify(run.stored.fanaticalLibraryItems))>20*1024*1024);
  assert.equal(run.stored.fanaticalLibraryItems.length,count);
  assert.equal(run.stored.fanaticalLibraryItems.find(p=>p.sourceItemId==='quota-product-0').manualMediaType,'comic');
  assert.deepEqual(run.stored.fanaticalProfileArchives,run.before.fanaticalProfileArchives);
  assert.deepEqual(run.stored.fanaticalHistoricalItems,run.before.fanaticalHistoricalItems);
  const fingerprints=[...run.stored.fanaticalScannedOrderFingerprints];
  list.push(summary);details[orderId]=detail;
  await new Promise(resolve=>setImmediate(resolve));
  const updated=await run.send(false);assert.equal(updated.ok,true,updated.error);assert.equal(updated.summary.ordersScanned,1);
  assert.equal(run.stored.fanaticalLibraryItems.length,count+1);
  const foreignId=run.before.fanaticalProfileArchives[0].items[0].sourceItemId;
  assert.ok(run.stored.fanaticalLibraryItems.every(p=>p.sourceItemId!==foreignId));
  assert.ok(fingerprints.every(value=>run.stored.fanaticalScannedOrderFingerprints.includes(value)));
  const saved=structuredClone(run.stored);
  for(const error of ['Resource::kQuotaBytes quota exceeded','Disk write failed']){
    await new Promise(resolve=>setImmediate(resolve));
    failure=error;const reply=await run.send(true);assert.equal(reply.ok,false);assert.match(reply.error,/previous purchases.*kept/);
    for(const key of quotaProtectedFields)assert.deepEqual(run.stored[key],saved[key],`${key} survives ${error}`);
    assert.equal(run.stored.fanaticalSyncControl,null);
    assert.equal(run.stored.fanaticalLastScanAttempt.status,'incomplete');
  }
});

function harness({ list = [summary], details = { [orderId]: detail }, headers = {}, status = 200, invalidJSON = false, known = [], scriptResult, respond, authRead=()=>'SECRET-TOKEN', pageOverrides = {}, initial = {}, onSet, partial = true, runtime = workerRuntime } = {}) {
  // Import atomicity is measured independently of companion discovery. This
  // standalone fixture has an explicit new-model opt-out; default migration
  // and installed automatic sharing are exercised in their own suites.
  const stored = structuredClone({ ...previous, galacticPurchaseSharing:{version:1,humble:false,fanatical:false}, fanaticalAccountId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',fanaticalProfileLabel:'fixture',fanaticalProfileArchives:[],fanaticalScannedOrderFingerprints: known, ...initial });
  const before = structuredClone(stored); const writes = []; const paths = []; const receipts = [];
  const listeners=[]; let active = 0; let maxActive = 0;
  const page = { TextEncoder, crypto: webcrypto, URL, AbortController, setTimeout, clearTimeout, ...pageOverrides, localStorage: { getItem: () => JSON.stringify({ token:authRead() }) }, fetch: async (url, options) => {
    paths.push(url); active++; maxActive = Math.max(active, maxActive);
    let reply;
    try { reply = respond ? await respond(url, options) : { status, headers, data: url === '/api/user/orders' ? list : details[url.split('/').at(-1)] }; }
    finally { active--; }
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, headers: new Headers(reply.headers), json: async () => {
      if (invalidJSON) throw new Error('SECRET raw invalid JSON');
      return reply.json ? reply.json(options) : structuredClone(reply.data);
    } };
  } };
  const chrome = { runtime: { id:'a'.repeat(32),getURL:()=>`chrome-extension://${'a'.repeat(32)}/`, onMessage: { addListener(handler) { listeners.push(handler); } } }, tabs: { query: async () => [{ id: 1, url: 'https://www.fanatical.com/en/orders' }] }, storage: { local: {
    get: async (defaults) => ({ ...defaults, ...structuredClone(stored) }),
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete stored[key];},
    set: async (changes) => { if(onSet)await onSet(changes); if(Object.keys(changes).some(key=>key!=='fanaticalSyncControl'))writes.push(structuredClone(changes)); Object.assign(stored, structuredClone(changes)); }
  } }, scripting: { executeScript: async ({ func, args }) => {
    assert.equal(args[0].allowPartial,true,'worker must use its real partial-capable contract');
    if (scriptResult) return scriptResult();
    // Execute the serialized function in a separate page world, just like Chrome.
    const mainWorld = vm.runInNewContext(`(${func.toString()})`, page);
    const result = await mainWorld(...args); receipts.push(structuredClone(result)); return [{ result }];
  } } };
  const worker = runtime.run({chrome},{prelude:purchaseModules});
  return { stored, before, writes, paths, receipts,
    // Strict acquisition remains independently tested. It is not a worker
    // configuration: production always requests the versioned partial receipt.
    strictScan: (fullScan=true)=>vm.runInNewContext('('+importFanaticalOrdersInPage.toString()+')',page)({fullScan,knownOrderFingerprints:known,allowPartial:false}),
    get maxActive() { return maxActive; }, scan: (fullScan = true,progressId='') => worker.importPurchases({ fullScan,progressId,profileLabel:'fixture',confirmed:true }),
    store: (operation,args,url='https://www.fanatical.com/en/orders',id=chrome.runtime.id,senderOverrides={})=>new Promise(resolve=>dispatch(listeners,{type:'FANATICAL_STORE',operation,args},{id,url,frameId:0,tab:{id:1,url},...senderOverrides},resolve)),
    control: action => new Promise(resolve => dispatch(listeners,{ type: 'FANATICAL_SCAN_CONTROL', action },{id:chrome.runtime.id,url:'https://www.fanatical.com/en/orders',frameId:0,tab:{id:1,url:'https://www.fanatical.com/en/orders'}},resolve)),
    send: (fullScan = true,overrides={},senderOverrides={}) => new Promise((resolve) => dispatch(listeners,{ type: 'FANATICAL_IMPORT_PURCHASES', fullScan,profileLabel:'fixture',confirmed:true,...overrides }, {id:chrome.runtime.id,url:'https://www.fanatical.com/en/orders',frameId:0,tab:{id:1,url:'https://www.fanatical.com/en/orders'},...senderOverrides}, resolve)) };
}

test('complete candidate gate exercises real acquisition and guarded worker; missing, bypassed and no-op validators fail the gate', {skip:!workerRuntime.imports.some(i=>i.path==='./acquisition-contract.mjs')}, async()=>{
  const url=workerSourceURL(),source=fs.readFileSync(url,'utf8');
  async function gate(runtime){
    assert(runtime.imports.some(i=>i.path==='./acquisition-contract.mjs'),'guarded worker must import its validator');
    const live=harness({runtime,partial:true,headers:{'x-total-count':'1'}});
    const saved=await live.send(true);assert.equal(saved.ok,true,saved.error);
    assert.equal(live.stored.fanaticalLibraryItems.length,1);
    const receipt=structuredClone(live.receipts.at(-1));
    assert.equal(receipt.acquisitionContract.version,1,'real engine must emit the versioned contract');
    receipt.acquisitionContract.version=999;
    const invalid=harness({runtime,partial:true,scriptResult:()=>[{result:receipt}]});
    await assert.rejects(invalid.scan(),/Invalid or contradictory Fanatical acquisition contract/);
    assert.deepEqual(invalid.stored.fanaticalLibraryItems,invalid.before.fanaticalLibraryItems);
    assert.deepEqual(invalid.stored.fanaticalScannedOrderFingerprints,invalid.before.fanaticalScannedOrderFingerprints);
  }
  await gate(workerRuntime);
  const baseline=await prepareWorker({url,source:source.replace(/^import \{assertFanaticalAcquisitionContract[^\n]*\n/mu,'')});
  await assert.rejects(gate(baseline),/guarded worker must import/);
  const missing=source.replace(/^import \{assertFanaticalAcquisitionContract[^\n]*\n/mu,'');
  await assert.rejects(gate(await prepareWorker({url,source:missing})),/guarded worker must import/);
  await assert.rejects(prepareWorker({url,load:async target=>{if(target.endsWith('/acquisition-contract.mjs'))throw Error('deliberately missing');return import(target);}}),/Worker dependency could not load/);
  const noop=await prepareWorker({url,load:async target=>target.endsWith('/acquisition-contract.mjs')?{...await import(target),assertFanaticalAcquisitionContract:()=>({finished:true})}:import(target)});
  await assert.rejects(gate(noop),/Missing expected rejection/);
  const bypass=source.replace('const authority=assertFanaticalAcquisitionContract(result[0]?.result,{fullScan,knownOrderFingerprints,accountOrderFingerprints});','const authority={finished:true};');
  assert.notEqual(bypass,source,'negative control must actually remove validation');
  await assert.rejects(gate(await prepareWorker({url,source:bypass})),/Missing expected rejection/);
});

test('failure reports cross the MAIN boundary as allowlisted aggregates, never page messages or identifiers',async()=>{
  for(const [options,code,stage] of [
    [{authRead:()=>''},'authentication-missing','authentication'],
    [{status:403},'authentication-rejected','listing'],
    [{invalidJSON:true},'listing-unreadable','listing'],
    [{list:[{...summary,items:[]}]},'summaries-unreadable','summaries'],
    [{details:{[orderId]:{...detail,items:[]}}},'details-unreadable','details'],
    [{pageOverrides:{TextEncoder:class{constructor(){throw Error('SECRET account@example.test order-123456');}}}},'page-exception','summaries']
  ]){
    const run=harness({headers:{'x-total-count':'1'},...options}),reply=await run.send(false);
    const partialFailure=['summaries-unreadable','details-unreadable'].includes(code);
    assert.equal(reply.ok,partialFailure);const diagnostic=reply.scanDiagnostic??reply.summary.scanDiagnostic;assert.equal(diagnostic.code,code);assert.equal(diagnostic.stage,stage);
    assert.equal(diagnostic.requestedOperation,'quick');assert.equal(diagnostic.selectedMode,'quick');
    assert.equal(diagnostic.sourceAccountVerified,false);assert.equal(diagnostic.storageAdmission,partialFailure?'committed':'not-reached');
    assert.equal(diagnostic.previousLibraryPreserved,true);
    assert(!/SECRET|order-123456|account@|New purchase|TOKEN/u.test(JSON.stringify(reply)));
    for(const key of ['fanaticalLibraryItems','fanaticalImportSummary','fanaticalScannedOrderFingerprints'])assert.deepEqual(run.stored[key],partialFailure&&key==='fanaticalLibraryItems'?run.before[key].map(item=>({...item,purchaseDate:item.purchaseDate??null})):run.before[key]);
  }
  const unsafe=harness({scriptResult:()=>[{result:{fanaticalImportFailure:1,code:'PRIVATE ACCOUNT',diagnostic:{stage:'PRIVATE',authentication:'PRIVATE',pagesAttempted:'PRIVATE',httpStatus:'PRIVATE',token:'SECRET',ordersRecognized:Infinity},message:'SECRET'}}]});
  const reply=await unsafe.send();assert.equal(reply.scanDiagnostic.code,'page-exception');assert.equal(reply.scanDiagnostic.stage,'unknown');assert(!/PRIVATE|SECRET/u.test(JSON.stringify(reply)));
});

test('a named account with missing or corrupt initialization selects a full scan before acquisition',async()=>{
  for(const initial of [{fanaticalImportSummary:null},{fanaticalScannedOrderFingerprints:null},{fanaticalScannedOrderFingerprints:['damaged']}]){
    const run=harness({initial}),reply=await run.send(false);assert.equal(reply.ok,true,reply.error);
    assert.equal(reply.summary.scanMode,'full');assert.equal(reply.summary.scanDiagnostic.requestedOperation,'quick');
    assert.equal(reply.summary.scanDiagnostic.selectedMode,'full');assert.equal(reply.summary.ordersScanned,1);
    assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints,[fingerprint(orderId)]);
  }
});

test('realistic history variations preserve strict acquisition and distinguish failure stages',async()=>{
  const variants=[
    ['one order',longHistory(1,20),true],
    ['several on one page',longHistory(7,20),true],
    ['multiple full pages',longHistory(40,20),true],
    ['partial last page',longHistory(43,20),true],
    ['many pages',longHistory(257,20),true],
    ['older sparse metadata',{list:[summary],details:{[orderId]:{...detail,date:'2011-03-02T00:00:00Z'}}},true],
    ['mixed products',{list:[{...summary,items:[{name:'Bundle',bundles:[{games:['game','book','software','audiobook','video','elearning'].map((type)=>({name:'Synthetic '+type}))}]}]}],details:{[orderId]:{...detail,items:[{...detail.items[0],bundles:[{games:['game','book','software','audiobook','video','elearning'].map(type=>({_id:'product-'+type,name:'Synthetic '+type,type}))}]}]}}},true],
    ['delayed list',{respond:async path=>{await new Promise(r=>setTimeout(r,10));return {status:200,data:path==='/api/user/orders'?[summary]:detail};}},true],
    ['late HTTP failure',{...retryClock(),respond:async path=>path==='/api/user/orders'?{status:200,data:[summary],headers:{'x-total-count':'2',link:'<?page=2>; rel="next"'}}:{status:503}},false],
    ['duplicate page',{respond:async()=>({status:200,data:[summary],headers:{link:'<?page=2>; rel="next"'}})},false],
    ['genuine empty',{list:[],initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}},true],
    ['unauthenticated empty HTML',{respond:async()=>({status:200,data:'<html>Sign in</html>'})},false],
    ['unknown continuation shape',{list:[summary],headers:{'x-total-count':'2',link:'</account/orders?page=2>; rel="next"'}},false],
    ['malformed purchase',{details:{[orderId]:{...detail,items:[{...detail.items[0],bundles:[{games:[{name:'Missing identity'}]}]}]}}},false]
  ];
  for(const [name,options,complete]of variants){
    const strict=harness(options);if(complete)await strict.strictScan();else await assert.rejects(strict.strictScan(),undefined,name);
    const run=harness(options),reply=await run.send(true);
    if(complete)assert.equal(reply.ok,true,name);
    if(!complete&&reply.ok){assert.equal(reply.summary.coverage.complete,false,name);assert.equal(reply.summary.completeCheckpointAdvanced,false,name);}
    const report=reply.scanDiagnostic??reply.summary.scanDiagnostic;
    assert.equal(report.storageAdmission,reply.ok?'committed':'not-reached',name);
    assert(!JSON.stringify(report).includes('SECRET'),name);
    if(!reply.ok)for(const key of ['fanaticalLibraryItems','fanaticalImportSummary','fanaticalScannedOrderFingerprints'])assert.deepEqual(run.stored[key],run.before[key],name);
  }
});

test('serialized importer emits only aggregate progress and explains missing saved scan history', async () => {
  const messages=[],progressId='a'.repeat(32);
  const pageOverrides={window:{postMessage:(data,origin)=>messages.push({data:structuredClone(data),origin})}};
  const run=harness({pageOverrides});
  const result=await run.scan(false,progressId);
  assert.equal(result.scanDiagnostic.requestedOperation,'quick');
  const legacy=messages.filter(message=>message.data.progress.phase!=='activity');
  assert.deepEqual(legacy.map(message=>message.data.progress.phase),['list','plan','details']);
  assert.equal(legacy[1].data.progress.scanHistoryMissing,true);
  assert.equal(legacy[2].data.progress.completed,1);
  assert.ok(messages.every(message=>message.origin==='https://www.fanatical.com'&&message.data.progressId===progressId));
  const text=JSON.stringify(messages);
  for(const value of ['SECRET-TOKEN',orderId,'New purchase','product-123456'])assert.equal(text.includes(value),false);
  messages.length=0;
  const known=harness({pageOverrides,known:[fingerprint(orderId)]});
  await known.scan(false,progressId);
  const plan=messages.find(message=>message.data.progress.phase==='plan');
  assert.equal(plan.data.progress.total,0);
  assert.equal(plan.data.progress.skipped,1);
  assert.equal(messages.some(message=>message.data.progress.phase==='details'),false);
});

test('HTTP-success malformed order lists never alter purchases, summary or fingerprints', async () => {
  for (const list of [null, {}, { orders: [] }, { error: 'SECRET' }, 'unreadable', [null], [{ _id: orderId }], [{ status: 'COMPLETE' }], [{ _id: 123456, status: 'COMPLETE' }], [summary, summary]]) {
    for (const full of [true, false]) {
      const run = harness({ list });
      await assert.rejects(run.strictScan(full), /unreadable|incomplete/);
      assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
      assert.equal(run.writes.length, 0);
    }
  }
});

test('serialized purchase importer retains only bounded bibliographic leaves for matching', async () => {
  const expanded = structuredClone(detail);
  Object.assign(expanded.items[0].bundles[0].games[0], {
    type: 'manga', authors: ['Writer', { key: 'SECRET-AUTHOR' }], language: 'en', run: '2020', series: 'Saga', issue: '1/2', edition: 'First', publisher: 'Publisher',
    token: 'SECRET-TOKEN', metadata: { downloadUrl: 'SECRET-URL' }
  });
  const run = harness({ details: { [orderId]: expanded } });
  await run.scan();
  const item = run.stored.fanaticalLibraryItems[0];
  assert.equal(item.mediaType, 'book');
  assert.deepEqual(item.authors, ['Writer']);
  assert.equal(item.run, '2020'); assert.equal(item.language, 'en'); assert.equal(item.issue, '1/2');
  assert.equal(JSON.stringify(run.receipts).includes('SECRET'), false);
  assert.equal(JSON.stringify(item).includes('SECRET'), false);
});

test('invalid JSON, partial HTTP success and unusable pagination indicators preserve the library', async () => {
  for (const config of [{ invalidJSON: true }, { status: 206 }, { headers: { link: '</api/user/orders?page=2>; rel="next"' } }, { headers: { link: '</api/user/orders?page=2>; rel="prev next"' } }, { headers: { 'x-total-count': '2' } }, { headers: { 'content-range': 'items 0-0/2' } }, { headers: { 'content-range': 'items 1-1/2' } }]) {
    const run = harness(config);
    await assert.rejects(run.strictScan(), /unreadable|incomplete/);
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
    assert.equal(run.writes.length, 0);
  }
});

test('a genuine empty array is a validated empty account, not a failed read', async () => {
  const run = harness({ list: [], headers: { 'content-range': 'items */0', 'x-total-count': '0' } });
  const result = await run.scan();
  assert.equal(result.ordersScanned, 0);
  assert.equal(result.ownedLeafProducts, 0);
  assert.match(result.historyCoverage, /Valid empty order history/);
  assert.deepEqual(run.stored.fanaticalLibraryItems, []);
  assert.equal(run.paths.length, 1);
  assert.equal(run.writes.length, 1);
});

test('quick scan of a valid empty account preserves existing records rather than replacing them', async () => {
  const run = harness({ list: [] });
  await run.scan(false);
  assert.deepEqual(run.stored.fanaticalLibraryItems, run.before.fanaticalLibraryItems.map(item=>({...item,purchaseDate:item.purchaseDate??null})));
});

test('a refunded known order remains listed coverage, but is not imported as owned', async () => {
  const run = harness({ headers:{'x-total-count':'1'},list: [{ _id: orderId, status: 'REFUNDED' }], known: [fingerprint(orderId)] });
  const result = await run.scan();
  assert.equal(result.ordersScanned, 0);
  assert.equal(run.paths.length, 1);
  assert.deepEqual(run.stored.fanaticalLibraryItems, []);
  assert.equal(result.historyCoverage.includes('Valid empty order history'), false);
});

test('a list missing known orders is not accepted as complete, even if it is an empty array', async () => {
  for (const list of [[], [summary]]) {
    const run = harness({ list, known: [fingerprint('missing-123456')] });
    await assert.rejects(run.strictScan(), /omits previously scanned/);
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
    assert.equal(run.writes.length, 0);
  }
});

test('malformed/mismatched/non-complete details and unsupported leaf shapes cannot rebuild', async () => {
  const invalid = [null, {}, { ...detail, _id: 'different-123456' }, { ...detail, status: 'REFUNDED' }, { ...detail, items: null }, { ...detail, items: [] }, { ...detail, items: [{ _id: 'bundle-123456', name: 'Bundle' }] }, { ...detail, items: [{ _id: 'bundle-123456', name: 'Bundle', bundles: [] }] }, { ...detail, items: [{ ...detail.items[0], bundles: [{ games: [] }] }] }, { ...detail, items: [{ ...detail.items[0], bundles: [{ games: [{ _id: 'product-123456' }] }] }] }];
  for (const broken of invalid) {
    for (const full of [true, false]) {
      const run = harness({ details: { [orderId]: broken } });
      await assert.rejects(run.strictScan(full), /unreadable|incomplete/);
      assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
      assert.equal(run.writes.length, 0);
    }
  }
});

test('one unreadable detail aborts the entire multi-order rebuild and quick scan', async () => {
  for (const full of [true, false]) {
    const run = harness({ list: [summary, { ...summary, _id: 'order-654321' }], details: { [orderId]: detail, 'order-654321': { error: 'SECRET' } } });
    await assert.rejects(run.strictScan(full));
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
    assert.equal(run.writes.length, 0);
  }
});

test('nonempty details must cover every product occurrence named in their order summary', async () => {
  const incompleteSummary = { ...summary, items: [{ ...summary.items[0], bundles: [{ games: [{ name: 'New purchase' }, { name: 'Missing purchase' }] }] }] };
  const duplicateSummary = { ...summary, items: [{ ...summary.items[0], bundles: [{ games: [{ name: 'New purchase' }, { name: 'New purchase' }] }] }] };
  for (const list of [[incompleteSummary], [duplicateSummary]]) {
    const run = harness({ list });
    await assert.rejects(run.strictScan(), /unreadable|incomplete/);
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
    assert.equal(run.writes.length, 0);
  }
});

test('full scan validates every completed order; quick scan validates only unseen ones', async () => {
  const full = harness({ known: [fingerprint(orderId)], headers: { 'x-total-count': '1', 'content-range': 'items 0-0/1' } });
  const fullResult = await full.scan();
  assert.equal(fullResult.ordersScanned, 1);
  assert.equal(full.stored.fanaticalLibraryItems[0].title, 'New purchase');
  const quick = harness({ known: [fingerprint(orderId)] });
  const quickResult = await quick.scan(false);
  assert.equal(quickResult.ordersScanned, 0);
  assert.equal(quickResult.ordersSkipped, 1);
  assert.equal(quick.paths.length, 1);
  assert.deepEqual(quick.stored.fanaticalLibraryItems, quick.before.fanaticalLibraryItems.map(item=>({...item,purchaseDate:item.purchaseDate??null})));
});

test('worker refuses missing, partial or silently lossy MAIN-world results before storage writes', async () => {
  const receipt = { schemaVersion: 1, ordersAvailable: 1, ordersScanned: 1, coverage: { complete: true, listedOrders: 1, validatedOrders: 1, emptyAccount: false, pagesFetched: 1, expectedTotal: null, paginationEvidence: 'array-only', retries: 0, concurrency: 3 }, orderFingerprints: [fingerprint(orderId)], items: [{ source: 'fanatical', sourceItemId: 'product-123456', title: 'Purchase', bundle: { sourceItemId: 'bundle-123456', title: 'Bundle' } }] };
  const bad = [undefined, {}, { ...receipt, coverage: undefined }, { ...receipt, ordersScanned: 0 }, { ...receipt, items: [] }, { ...receipt, coverage: { ...receipt.coverage, validatedOrders: 0 } }, { ...receipt, orderFingerprints: [] }, { ...receipt, orderFingerprints: ['bad'] }, { ...receipt, items: [{ title: 'Dropped item' }] }, { ...receipt, items: [...receipt.items, ...receipt.items] }];
  for (const result of bad) {
    const run = harness({ scriptResult: () => [{ result }] });
    await assert.rejects(run.scan(), /unreadable|incomplete|Invalid or contradictory/);
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
    assert.equal(run.writes.length, 0);
  }
  const noResult = harness({ scriptResult: () => [] });
  await assert.rejects(noResult.scan(), /complete result/);
  assert.equal(noResult.writes.length, 0);
});

test('scan failures expose no raw response, token or order details', async () => {
  const run = harness({ invalidJSON: true });
  await assert.rejects(run.scan(), (error) => !error.message.includes('SECRET') && /not changed/u.test(error.message));
});

function longHistory(count = 1000, pageSize = 40) {
  const orders = Array.from({ length: count }, (_, index) => {
    const id = `order-${String(index).padStart(6, '0')}`;
    return { summary: { ...summary, _id: id }, detail: { ...detail, _id: id, items: [{ ...detail.items[0], bundles: [{ games: [{ ...detail.items[0].bundles[0].games[0], _id: `product-${String(index).padStart(6, '0')}` }] }] }] } };
  });
  const respond = async (path, options) => {
    const url = new URL(path, 'https://www.fanatical.com');
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.authorization, 'SECRET-TOKEN');
    if (url.pathname === '/api/user/orders') {
      const page = Number(url.searchParams.get('page') || 1); const start = (page - 1) * pageSize;
      const data = orders.slice(start, start + pageSize).map((entry) => entry.summary);
      return { status: 200, data, headers: { 'x-total-count': String(count), 'content-range': `orders ${start}-${start + data.length - 1}/${count}`,
        ...(start + data.length < count ? { link: `</api/user/orders?page=${page + 1}>; rel="next"; title="Next, purchase page"` } : {}) } };
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
    const id = url.pathname.split('/').at(-1);
    return { status: 200, data: orders.find((entry) => entry.detail._id === id)?.detail };
  };
  return { orders, respond };
}

// Fast deterministic backoff tests: request watchdogs stay cancellable, while
// retry waits advance a virtual wall clock without real multi-second sleeps.
function retryClock({ watchdog = 1000 } = {}) {
  let now = Date.parse('2026-10-01T12:00:00Z'); const waits = [];
  const math = Object.create(Math); math.random = () => 0;
  return { waits, get now() { return now; }, pageOverrides: {
    Date: class extends Date { static now() { return now; } }, Math: math,
    setTimeout(callback, ms) {
      if (ms === 20000) return setTimeout(callback, watchdog);
      waits.push(ms); return setTimeout(() => { now += ms; callback(); }, 0);
    }
  } };
}

test('1,000 orders across 25 pages validate with no more than three detail fetches in flight', async () => {
  const history = longHistory();
  const run = harness(history);
  const result = await run.scan();
  assert.equal(result.ordersScanned, 1000); assert.equal(result.ownedLeafProducts, 1000);
  assert.equal(result.coverage.pagesFetched, 25); assert.equal(result.coverage.expectedTotal, 1000);
  assert.equal(result.coverage.paginationEvidence, 'range'); assert.equal(run.maxActive, 3);
  assert.equal(run.paths.length, 1025); assert.equal(run.writes.length, 1);
  assert.equal(run.stored.fanaticalScannedOrderFingerprints.length, 1000);
  assert.equal(JSON.stringify(run.stored).includes('SECRET'), false);
  const {fanaticalOrderNavigation,...publicState} = run.stored;
  assert.deepEqual(fanaticalOrderNavigation[publicState.fanaticalAccountId],Object.fromEntries(
    history.orders.map(({detail}) => [fingerprint(detail._id),detail._id])));
  assert.equal(JSON.stringify([publicState,result]).includes('order-000'), false);
});

test('quick scan traverses the entire long history but fetches only unseen completed orders', async () => {
  const history = longHistory(); const known = history.orders.slice(0, 995).map(({ summary: order }) => fingerprint(order._id));
  const run = harness({ ...history, known }); const result = await run.scan(false);
  assert.equal(result.ordersScanned, 5); assert.equal(result.ordersSkipped, 995);
  assert.equal(result.coverage.pagesFetched, 25); assert.equal(run.paths.length, 30);
  assert.equal(run.stored.fanaticalLibraryItems.length, 6); assert.equal(run.maxActive, 3);
});

test('explicit same-endpoint cursor links can complete without inventing query conventions', async () => {
  const secondId = 'order-654321';
  const run = harness({ respond: async (path) => {
    if (path === '/api/user/orders') return { status: 200, data: [summary], headers: { link: '<https://www.fanatical.com/api/user/orders?cursor=SECRET-CURSOR>; rel="next"' } };
    if (path.includes('?cursor=')) return { status: 200, data: [{ ...summary, _id: secondId }] };
    return { status: 200, data: { ...detail, _id: path.split('/').at(-1) } };
  } });
  const result = await run.scan();
  assert.equal(result.coverage.pagesFetched, 2); assert.equal(result.coverage.paginationEvidence, 'link');
  assert.match(result.historyCoverage, /no independent history total/);
  assert.equal(JSON.stringify(run.receipts).includes('SECRET'), false);
});

test('bare-array coverage explicitly discloses that silent truncation cannot be verified', async () => {
  const run = harness(); const result = await run.scan();
  assert.equal(result.coverage.paginationEvidence, 'array-only');
  assert.equal(result.coverage.complete,true);assert.equal(result.acquisitionComplete,true);assert.equal(result.scanDiagnostic.code,'complete');assert.equal(result.scanDiagnostic.terminalReached,true);assert.equal(result.scanDiagnostic.terminalVerified,false);
});

test('pagination loops, repeated orders, gaps, changing totals, missing next links and unreadable pages never commit', async () => {
  const second = { ...summary, _id: 'order-654321' };
  const cases = [
    [{ data: [summary], headers: { link: '</api/user/orders>; rel="next"' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"' } }, { data: [summary] }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"', 'content-range': 'orders 0-0/3' } }, { data: [second], headers: { 'content-range': 'orders 2-2/3' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"', 'x-total-count': '2' } }, { data: [second], headers: { 'x-total-count': '3' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"', 'content-range': 'orders 0-0/2' } }, { data: [second] }],
    [{ data: [summary], headers: { 'x-total-count': '2' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"' } }, { data: { orders: [second], total: 2 } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"' } }, { data: [], headers: { link: '<?page=3>; rel="next"' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="last"' } }],
    [{ data: [], headers: { 'x-total-count': '1' } }],
    [{ data: [summary], headers: { 'x-total-count': '0' } }],
    [{ data: [summary], headers: { link: '<?page=2>; rel="next"', 'x-total-count': '1' } }]
  ];
  for (const pages of cases) {
    for (const full of [true, false]) {
      let index = 0;
      const run = harness({ respond: async () => ({ status: 200, ...pages[index++] }) });
      await assert.rejects(run.strictScan(full), /incomplete|unreadable/u);
      assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before); assert.equal(run.writes.length, 0);
      assert.equal(run.paths.every((path) => new URL(path, 'https://www.fanatical.com').pathname === '/api/user/orders'), true);
    }
  }
});

test('unsafe or ambiguous pagination never receives the authorization token', async () => {
  for (const link of ['<https://evil.example/api/user/orders?page=2>; rel="next"', '</api/basket>; rel="next"', '<http://www.fanatical.com/api/user/orders?page=2>; rel="next"', '<https://user:password@www.fanatical.com/api/user/orders?page=2>; rel="next"', '<?page=2#secret>; rel="next"', '<?page=2>; rel="next", <?page=3>; rel="next"', '<?page=2>; rel="next"; anchor="/elsewhere"', '<?page=2>; rel="next"; rel="last"', '<?page=2>; rel="next']) {
    const run = harness({ headers: { link } });
    await assert.rejects(run.strictScan()); assert.equal(run.paths.length, 1); assert.equal(run.writes.length, 0);
  }
});

test('the page safety limit rejects an endless unique next-page chain', async () => {
  let page = 0;
  const run = harness({ respond: async () => {
    page++; return { status: 200, data: [{ ...summary, _id: `order-${String(page).padStart(6, '0')}` }], headers: { link: `<?page=${page + 1}>; rel="next"` } };
  } });
  await assert.rejects(run.strictScan(), /1,000-page safety limit/);
  assert.equal(run.paths.length, 1000); assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
});

test('transport errors and transient HTTP statuses retry GET with exponential backoff', async () => {
  for (const failure of ['network', 408, 429, 500, 502, 503, 504]) {
    const clock = retryClock(); let attempts = 0;
    const run = harness({ ...clock, respond: async (path) => {
      if (path === '/api/user/orders' && ++attempts < 3) {
        if (failure === 'network') throw new Error('SECRET socket error');
        return { status: failure };
      }
      return { status: 200, data: path === '/api/user/orders' ? [summary] : detail };
    } });
    const result = await run.scan();
    assert.deepEqual(clock.waits, [500, 1000]); assert.equal(result.coverage.retries, 2);
    assert.equal(run.paths.length, 4); assert.equal(run.writes.length, 1);
  }
});

test('Retry-After seconds and HTTP dates are respected; long delays stop rather than retry early', async () => {
  for (const kind of ['seconds', 'date', 'invalid']) {
    const clock = retryClock(); let attempts = 0;
    const header = kind === 'seconds' ? '2' : kind === 'date' ? new Date(clock.now + 2000).toUTCString() : 'nonsense';
    const run = harness({ ...clock, respond: async (path) => path === '/api/user/orders' && ++attempts === 1
      ? { status: 429, headers: { 'retry-after': header } } : { status: 200, data: path === '/api/user/orders' ? [summary] : detail } });
    await run.scan(); assert.deepEqual(clock.waits, [kind === 'invalid' ? 500 : 2000]);
  }
  const clock = retryClock();
  const run = harness({ ...clock, respond: async () => ({ status: 503, headers: { 'retry-after': '120' } }) });
  await assert.rejects(run.scan(), /try scanning again later/);
  assert.equal(run.paths.length, 1); assert.equal(clock.waits.length, 0); assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
});

test('timeouts cover response headers and body reads and exhaust a bounded retry budget', async () => {
  for (const body of [false, true]) {
    const clock = retryClock({ watchdog: 1 }); let aborted = 0;
    const hang = (options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => { aborted++; reject(new Error('SECRET timeout')); }, { once: true }));
    const run = harness({ ...clock, respond: async (_path, options) => body ? { status: 200, json: hang } : hang(options) });
    await assert.rejects(run.scan(), /three attempts/);
    assert.equal(run.paths.length, 3); assert.equal(aborted, 3); assert.deepEqual(clock.waits, [500, 1000]);
    assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before);
  }
});

test('expired sessions, permanent errors and malformed successful responses are not retried', async () => {
  for (const status of [400, 401, 403, 404, 206]) {
    const clock = retryClock(); const run = harness({ ...clock, status });
    await assert.rejects(run.scan()); assert.equal(run.paths.length, 1); assert.equal(clock.waits.length, 0);
  }
  const clock = retryClock(); const run = harness({ ...clock, invalidJSON: true });
  await assert.rejects(run.scan(), /unreadable/); assert.equal(run.paths.length, 1);
});

test('a failing detail stops the queue, aborts in-flight requests and preserves all existing scan state', async () => {
  const history = longHistory(30, 30); let aborted = 0;
  const run = harness({ respond: async (path, options) => {
    if (path === '/api/user/orders') return { status: 200, data: history.orders.map((entry) => entry.summary) };
    if (path.endsWith('000000')) { await new Promise((resolve) => setTimeout(resolve, 5)); return { status: 404 }; }
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => { aborted++; reject(new Error('SECRET abort')); }, { once: true }));
  } });
  await assert.rejects(run.strictScan());
  assert.equal(run.paths.length, 4); assert.equal(aborted, 2); assert.equal(run.maxActive, 3);
  assert.deepEqual(Object.fromEntries(Object.entries(run.stored).filter(([key])=>key!=='fanaticalSyncControl')), run.before); assert.equal(run.writes.length, 0);
});

test('runtime scan failures expose incomplete coverage without replacing purchases or successful summary', async () => {
  const run = harness({ invalidJSON: true }); const reply = await run.send();
  assert.equal(reply.ok, false); assert.match(reply.error, /Scan incomplete/);
  assert.deepEqual(run.stored.fanaticalLibraryItems, run.before.fanaticalLibraryItems);
  assert.deepEqual(run.stored.fanaticalImportSummary, run.before.fanaticalImportSummary);
  assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints, run.before.fanaticalScannedOrderFingerprints);
  assert.equal(run.stored.fanaticalLastScanAttempt.status, 'incomplete');
  assert.equal(JSON.stringify({ reply, writes: run.writes }).includes('SECRET'), false);
});

test('overlapping runtime imports are rejected without starting a second scan', async () => {
  let release;
  const run = harness({ respond: async (path) => {
    if (path === '/api/user/orders') await new Promise((resolve) => { release = resolve; });
    return { status: 200, data: path === '/api/user/orders' ? [summary] : detail };
  } });
  const first = run.send(); const second = await run.send(false);
  assert.equal(second.ok, false); assert.match(second.error, /already running/);
  while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
  release(); assert.equal((await first).ok, true); assert.equal(run.paths.length, 2);
});

test('detail retries stay bounded and a shared server cooldown also delays queued orders', async () => {
  const history = longHistory(6, 6); const clock = retryClock(); const started = []; let attempts = 0;
  const retryAfterDeadline = clock.now + 2000;
  const run = harness({ ...clock, respond: async (path, options) => {
    if (path === '/api/user/orders') return { status: 200, data: history.orders.map((entry) => entry.summary) };
    started.push({ path, at: clock.now });
    if (path.endsWith('000000') && ++attempts === 1) return { status: 503, headers: { 'retry-after': '2' } };
    return history.respond(path, options);
  } });
  const result = await run.scan(); assert.equal(result.coverage.retries, 1);
  assert.equal(result.ordersScanned, 6); assert.ok(run.maxActive <= 3);
  assert.equal(started.filter((entry) => entry.path.endsWith('000000')).length, 2);
  assert.ok(started.slice(3).every((entry) => entry.at >= retryAfterDeadline));
});

test('consistent count metadata validates a page chain without Content-Range', async () => {
  let page = 0;
  const run = harness({ respond: async (path) => {
    if (path.startsWith('/api/user/orders/')) return { status: 200, data: { ...detail, _id: path.split('/').at(-1) } };
    page++; return { status: 200, data: [{ ...summary, _id: `order-${String(page).padStart(6, '0')}` }], headers: { 'x-total-count': '2', ...(page === 1 ? { link: '<?page=2>; rel="next"' } : {}) } };
  } });
  const result = await run.scan(); assert.equal(result.coverage.paginationEvidence, 'count');
  assert.equal(result.coverage.expectedTotal, 2); assert.equal(result.coverage.pagesFetched, 2);
});

test('invalid coverage receipts cannot assert independent pagination validation', () => {
  const receipt = { schemaVersion: 1, ordersAvailable: 0, ordersScanned: 0, items: [], orderFingerprints: [],
    coverage: { complete: true, listedOrders: 0, validatedOrders: 0, emptyAccount: true, pagesFetched: 1, expectedTotal: null, paginationEvidence: 'array-only', retries: 0, concurrency: 3 } };
  for (const changes of [{ pagesFetched: 0 }, { pagesFetched: 1001 }, { pagesFetched: 2 }, { retries: -1 }, { concurrency: 1000 }, { paginationEvidence: 'verified' }, { paginationEvidence: 'link' }, { paginationEvidence: 'count' }, { expectedTotal: 1 }, { expectedTotal: 0 }, { pagesFetched: undefined }]) {
    assert.throws(() => validateScanResult({ ...receipt, coverage: { ...receipt.coverage, ...changes } }), /incomplete/);
  }
});

test('a broken response-body transport is retried, unlike malformed JSON', async () => {
  const clock = retryClock(); let attempts = 0;
  const run = harness({ ...clock, respond: async (path) => path === '/api/user/orders' && ++attempts === 1
    ? { status: 200, json: () => { throw new TypeError('SECRET interrupted body'); } }
    : { status: 200, data: path === '/api/user/orders' ? [summary] : detail } });
  const result = await run.scan(); assert.equal(result.coverage.retries, 1); assert.deepEqual(clock.waits, [500]);
  const overflowing = harness({ ...retryClock(), respond: async () => ({ status: 503, headers: { 'retry-after': '9'.repeat(400) } }) });
  await assert.rejects(overflowing.scan(), /try scanning again later/); assert.equal(overflowing.paths.length, 1);
});

test('a session change during serialized scanning prevents ownership writes without exposing tokens',async()=>{
  let reads=0;const run=harness({authRead:()=>++reads===1?'FIRST-SECRET':'SECOND-SECRET'});
  await assert.rejects(run.scan(),/session changed/);assert.equal(run.writes.length,0);assert.deepEqual(run.stored.fanaticalLibraryItems,run.before.fanaticalLibraryItems);
});


test('5,000 purchases across 100 pages retain every product and finish at bounded concurrency', async()=>{
  const run=harness(longHistory(5000,50)),result=await run.scan();assert.equal(result.ordersScanned,5000);assert.equal(result.ownedLeafProducts,5000);assert.equal(result.coverage.pagesFetched,100);assert.equal(result.coverage.expectedTotal,5000);assert.equal(run.maxActive,3);assert.equal(run.stored.fanaticalScannedOrderFingerprints.length,5000);
});
test('an advertised last page remains mandatory when later headers omit it, and cannot change mid-scan',async()=>{
  for(const changed of [false,true]){let page=0;const run=harness({respond:async()=>{page++;return {status:200,data:[{...summary,_id:'order-'+String(page).padStart(6,'0')}],headers:page===1?{link:'<?page=2>; rel="next", <?page=3>; rel="last"'}:changed?{link:'<?page=2>; rel="last"'}:{}};}});await assert.rejects(run.strictScan(),/incomplete/);assert.equal(run.writes.length,0);assert.deepEqual(run.stored.fanaticalLibraryItems,run.before.fanaticalLibraryItems);}
});


test('same-product purchases and quantities retain distinct, private order destinations',async()=>{
  const orders=[1,2].map(n=>{const id='repeat-order-'+n,leaf={...detail.items[0].bundles[0].games[0],status:'fulfilled',drm:{steam:true}};return {summary:{...summary,_id:id,items:[{name:'Bundle '+n,bundles:[{games:Array.from({length:n},()=>({name:leaf.name}))}]}]},detail:{...detail,_id:id,date:'2026-09-0'+n+'T00:00:00Z',items:[{...detail.items[0],name:'Bundle '+n,bundles:[{games:Array.from({length:n},()=>leaf)}]}]}};});
  const run=harness({respond:async path=>({status:200,headers:path==='/api/user/orders'?{'x-total-count':String(orders.length)}:{},data:path==='/api/user/orders'?orders.map(row=>row.summary):orders.find(row=>row.detail._id===path.split('/').at(-1))?.detail})});await run.scan();let item=run.stored.fanaticalLibraryItems[0];assert.equal(run.stored.fanaticalLibraryItems.length,1);assert.equal(item.purchaseOrigins.length,2);assert.deepEqual(item.purchaseOrigins.map(row=>row.quantity),[1,2]);assert.equal(item.bundle.title,'Bundle 2');
  const third=structuredClone(orders[0]);third.summary._id=third.detail._id='repeat-order-3';third.detail.date='2026-09-03T00:00:00Z';orders.push(third);await run.scan(false);item=run.stored.fanaticalLibraryItems[0];assert.equal(item.purchaseOrigins.length,3);await run.scan(false);assert.equal(run.stored.fanaticalLibraryItems[0].purchaseOrigins.length,3);
  const account=run.stored.fanaticalAccountId, url='chrome-extension://'+'a'.repeat(32)+'/src/options.html';
  const rows=localKeyReminders(run.stored.fanaticalLibraryItems);
  for(const row of rows) {
    const n=Number(row.purchasedAt.slice(8,10));
    assert.equal(row.purchaseRef,fingerprint('repeat-order-'+n));
    assert.equal((await run.store('keyReminderDestination',[account,row.ref],url)).result,orderNavigationUrl('repeat-order-'+n));
    assert.equal((await run.store('orderDestination',[account,row.purchaseRef],url)).result,orderNavigationUrl('repeat-order-'+n));
  }
  assert.equal((await run.store('keyReminderDestination',['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',rows[0].ref],url)).ok,false);
  assert.equal((await run.store('keyReminderDestination',[account,rows[0].ref])).ok,false,'provider content scripts cannot request the destination');
  assert.equal((await run.store('orderDestination',[account,rows[0].purchaseRef])).ok,false,'provider content scripts cannot request Library destinations');
  const {fanaticalOrderNavigation,...publicState}=run.stored;
  assert.equal(Object.keys(fanaticalOrderNavigation[account]).length,3);
  const backup=(await run.store('backup',[],url)).result;
  const [source]=await GalacticPurchaseAdapters.accounts('fan',run.stored);
  const shared=await GalacticPurchaseAdapters.snapshot('fan',run.stored,source.accountRef);
  assert(!JSON.stringify([publicState,backup,shared]).includes('repeat-order-'));
  const catalog=createTitleCatalog(run.stored.fanaticalLibraryItems);
  assert(!JSON.stringify(catalog).includes('repeat-order-'));
  assert(!createTitleCatalogCsv(run.stored.fanaticalLibraryItems).includes('repeat-order-'));
  delete run.stored.fanaticalOrderNavigation;
  assert.equal((await run.store('keyReminderDestination',[account,rows[0].ref],url)).result,null);
  run.paths.length=0;
  const refreshed=await run.send(false);assert(refreshed.ok,refreshed.error);
  assert.equal(run.paths.length,1,'a Quick scan recovers older links from the already-read listing');
  assert.deepEqual(run.stored.fanaticalOrderNavigation,fanaticalOrderNavigation);
  assert(!JSON.stringify(refreshed).includes('repeat-order-'));
  const restored=await run.store('restore',[backup],url);assert(restored.ok,restored.error);
  assert.deepEqual(run.stored.fanaticalOrderNavigation,fanaticalOrderNavigation,'same-account restore retains verified local links');
  const portable=harness();
  const copied=await portable.store('restore',[{...backup,fanaticalOrderNavigation}],url);assert(copied.ok,copied.error);
  assert.equal((await portable.store('keyReminderDestination',[account,rows[0].ref],url)).result,null,'portable backup never contains a raw order ID');
});

test('navigation accepts an opaque path segment only when its digest matches eligible evidence',async()=>{
  const id='000000a1b2c3d4e5f6000123', ref=fingerprint(id), foreign='000000a1b2c3d4e5f6000124';
  const receipt={verifiedOrderFingerprints:[ref],orderFingerprints:[ref]};
  for(const invalid of ['../orders','order/123','id%2fescape','https://www.fanatical.com/en/orders/abc',null,{}])assert.equal(orderNavigationUrl(invalid),null);
  assert.equal(orderNavigationUrl(id),'https://www.fanatical.com/en/orders/'+id);
  assert.deepEqual(await checkedOrderNavigation([[ref,foreign],[fingerprint(foreign),foreign],[ref,id]],receipt,[]),[[ref,id]]);
});


test('profile operations are limited to own settings and order pages, with explicit account confirmation',async()=>{
  const run=harness(),before=structuredClone(run.stored),args=[{profileLabel:'fixture',expectedActiveLabel:'fixture',newLabel:'personal',confirmed:true}];
  for(const url of ['https://www.fanatical.com/en/bundle/test','https://www.fanatical.com.evil.test/en/orders','https://other.example/en/orders'])for(const operation of ['selectProfile','renameProfile']){const reply=await run.store(operation,args,url);assert.equal(reply.ok,false);assert.match(reply.error,/Untrusted/);assert.deepEqual(run.stored,before);}
  assert.equal((await run.store('renameProfile',args,'https://www.fanatical.com/en/orders','foreign')).ok,false);
  const noConfirm=await run.store('renameProfile',[{...args[0],confirmed:false}]);assert.equal(noConfirm.ok,false);assert.deepEqual(run.stored,before);
  assert.equal((await run.store('profiles',[])).ok,true);assert.equal((await run.store('renameProfile',args,'chrome-extension://'+'a'.repeat(32)+'/src/options.html')).ok,true);assert.equal(run.stored.fanaticalProfileLabel,'personal');
});


test('SPA navigation from fanatical storefront to /orders preserves trusted top-frame senders and rejects subframes or spoofed origins',async()=>{
  const run=harness({partial:true,headers:{'x-total-count':'1'}}),args=[{profileLabel:'fixture',expectedActiveLabel:'fixture',newLabel:'spa-renamed',confirmed:true}];
  const spaSender={frameId:0,tab:{id:1,url:'https://www.fanatical.com/en/orders'}};
  assert.equal((await run.store('profiles',[],'https://www.fanatical.com/en/',undefined,spaSender)).ok,true);
  assert.equal((await run.store('selectProfile',[{profileLabel:'fixture',expectedActiveLabel:'fixture',confirmed:true}],'https://www.fanatical.com/en/',undefined,spaSender)).ok,true);
  assert.equal((await run.store('renameProfile',args,'https://www.fanatical.com/en/',undefined,spaSender)).ok,true);
  assert.equal(run.stored.fanaticalProfileLabel,'spa-renamed');
  const imported=await run.send(true,{profileLabel:'spa-renamed'},{url:'https://www.fanatical.com/en/',...spaSender});
  assert.equal(imported.ok,true);
  assert.equal(imported.summary.ordersScanned,1);
  for(const bad of [
    {label:'subframe',url:'https://www.fanatical.com/en/',overrides:{frameId:1,tab:{id:1,url:'https://www.fanatical.com/en/orders'}}},
    {label:'non-orders-tab',url:'https://www.fanatical.com/en/',overrides:{frameId:0,tab:{id:1,url:'https://www.fanatical.com/en/bundle/test'}}},
    {label:'spoofed-sender-url',url:'https://www.fanatical.com.evil.test/en/',overrides:{frameId:0,tab:{id:1,url:'https://www.fanatical.com/en/orders'}}}
  ]){
    const storeReply=await run.store('profiles',[],bad.url,undefined,bad.overrides);
    assert.equal(storeReply.ok,false,bad.label);
    assert.match(storeReply.error,/Untrusted/,bad.label);
    const importReply=await run.send(true,{profileLabel:'spa-renamed'},{url:bad.url,...bad.overrides});
    assert.equal(importReply.ok,false,bad.label);
  }
});


test('orders sender security enforces parsed origin/path, top-frame, extension ID, and current tab URL across navigation races and prefix attacks',async()=>{
  const run=harness({partial:true,headers:{'x-total-count':'1'}});
  const extUrl=`chrome-extension://${'a'.repeat(32)}/src/options.html`;
  for(const okSender of [
    {label:'direct-en-orders',url:'https://www.fanatical.com/en/orders',tab:{id:1,url:'https://www.fanatical.com/en/orders'}},
    {label:'direct-root-orders-slash',url:'https://www.fanatical.com/orders/',tab:{id:1,url:'https://www.fanatical.com/orders/?page=2#top'}},
    {label:'spa-locale-orders',url:'https://www.fanatical.com/en/bundle/some-bundle',tab:{id:1,url:'https://www.fanatical.com/pt-br/orders?ref=nav'}},
    {label:'reload-after-spa',url:'https://www.fanatical.com/en/orders',tab:{id:1,url:'https://www.fanatical.com/en/orders#loaded'}},
    {label:'stale-sender-back-to-orders',url:'https://www.fanatical.com/en/account',tab:{id:1,url:'https://www.fanatical.com/en/orders'}}
  ]){
    const storeReply=await run.store('profiles',[],okSender.url,undefined,{frameId:0,tab:okSender.tab});
    assert.equal(storeReply.ok,true,okSender.label);
    const importReply=await run.send(true,{profileLabel:'fixture'},{url:okSender.url,frameId:0,tab:okSender.tab});
    assert.equal(importReply.ok,true,okSender.label);
  }
  const attacks=[
    {label:'stale-orders-after-navigated-away',url:'https://www.fanatical.com/en/orders',tab:{id:1,url:'https://www.fanatical.com/en/bundle/test'}},
    {label:'stale-orders-host-perm-redacted',url:'https://www.fanatical.com/en/orders',tab:{id:1}},
    {label:'stale-orders-external-tab',url:'https://www.fanatical.com/en/orders',tab:{id:1,url:'https://other.example/en/orders'}},
    {label:'missing-tab-id',url:'https://www.fanatical.com/en/orders',tab:{url:'https://www.fanatical.com/en/orders'}},
    {label:'subframe-orders',url:'https://www.fanatical.com/en/orders',frameId:1,tab:{id:1,url:'https://www.fanatical.com/en/orders'}},
    {label:'missing-frameId-orders',url:'https://www.fanatical.com/en/orders',frameId:undefined,tab:{id:1,url:'https://www.fanatical.com/en/orders'}},
    {label:'wrong-extension-id',url:'https://www.fanatical.com/en/orders',id:'b'.repeat(32),tab:{id:1,url:'https://www.fanatical.com/en/orders'}},
    {label:'http-scheme',url:'http://www.fanatical.com/en/orders',tab:{id:1,url:'http://www.fanatical.com/en/orders'}},
    {label:'non-standard-port',url:'https://www.fanatical.com:8443/en/orders',tab:{id:1,url:'https://www.fanatical.com:8443/en/orders'}},
    {label:'lookalike-subdomain-host',url:'https://www.fanatical.com.evil.test/en/orders',tab:{id:1,url:'https://www.fanatical.com.evil.test/en/orders'}},
    {label:'lookalike-suffix-host',url:'https://evilfanatical.com/en/orders',tab:{id:1,url:'https://evilfanatical.com/en/orders'}},
    {label:'userinfo-redirect',url:'https://www.fanatical.com@evil.test/en/orders',tab:{id:1,url:'https://www.fanatical.com@evil.test/en/orders'}},
    {label:'userinfo-same-host',url:'https://user@www.fanatical.com/en/orders',tab:{id:1,url:'https://user@www.fanatical.com/en/orders'}},
    {label:'url-prefix-orders-history',url:'https://www.fanatical.com/en/orders-history',tab:{id:1,url:'https://www.fanatical.com/en/orders-history'}},
    {label:'subpath-under-orders',url:'https://www.fanatical.com/en/orders/extra',tab:{id:1,url:'https://www.fanatical.com/en/orders/extra'}},
    {label:'dot-dot-traversal-to-bundle',url:'https://www.fanatical.com/en/orders',tab:{id:1,url:'https://www.fanatical.com/en/orders/../bundle/test'}},
    {label:'bundle-containing-orders',url:'https://www.fanatical.com/en/bundle/orders',tab:{id:1,url:'https://www.fanatical.com/en/bundle/orders'}},
    {label:'home-page-only',url:'https://www.fanatical.com/en/',tab:{id:1,url:'https://www.fanatical.com/en/'}},
    {label:'extension-page-cannot-trigger-page-import',url:extUrl,tab:{id:1,url:extUrl}}
  ];
  for(const bad of attacks){
    const importReply=await run.send(true,{profileLabel:'fixture'},{id:bad.id??'a'.repeat(32),url:bad.url,frameId:'frameId' in bad?bad.frameId:0,tab:bad.tab});
    assert.equal(importReply.ok,false,bad.label);
    if(bad.url!==extUrl){
      const storeReply=await run.store('profiles',[],bad.url,bad.id,{frameId:'frameId' in bad?bad.frameId:0,tab:bad.tab});
      assert.equal(storeReply.ok,false,bad.label);
      assert.match(storeReply.error,/Untrusted/,bad.label);
    }
  }
  const subframePatch=await run.store('wishlist',['add',[]],'https://www.fanatical.com/en/bundle/test',undefined,{frameId:2,tab:{id:1,url:'https://www.fanatical.com/en/bundle/test'}});
  assert.equal(subframePatch.ok,false);
  assert.match(subframePatch.error,/Untrusted/);
});

test('a sparse order whose gift is renamed in detail resolves only with the matching parent ID, saves its paid bundles meanwhile, stays retryable and repeats idempotently',async()=>{
 const giftId='synthetic-gift-parent',paid=n=>({_id:'synthetic-paid-'+n,name:'Synthetic paid '+n,bundles:[{games:[0,1].map(i=>({_id:`synthetic-paid-${n}-${i}`,name:`Paid ${n} ${i}`,type:'game'}))}]});
 const gift={_id:giftId,name:'Synthetic revealed game',type:'game',display_type:'game',isFreeProduct:true,mystery:true,reveal_template:'present',status:'fulfilled',bundles:[],drm:{steam:true}};
 const giftOrder='synthetic-gift-order',detailed={_id:giftOrder,status:'COMPLETE',date:'2026-11-12',items:[paid(1),paid(2),gift]};
 const summaryFor=withId=>({_id:giftOrder,status:'COMPLETE',date:'2026-11-12',items:[{_id:'synthetic-paid-1',name:'Synthetic paid 1',bundles:[]},{_id:'synthetic-paid-2',name:'Synthetic paid 2',bundles:[]},{...(withId?{_id:giftId}:{}),name:'Synthetic seasonal present',bundles:[]}]});
 const list=[summary,summaryFor(false)],details={[orderId]:detail,[giftOrder]:detailed},run=harness({list,details,initial:{rejectedPurchaseItems:[]}});
 const first=await run.send(true);assert(first.ok,first.error);
 assert.equal(first.summary.unresolvedOrders,1);assert.equal(first.summary.scanDiagnostic.compatibility.productMismatches.records[0].category,'parent-missing');
 assert.equal(first.summary.scanDiagnostic.compatibility.productMismatches.records[0].parentContext.missingParentHasId,false);
 assert(run.stored.fanaticalLibraryItems.some(i=>i.sourceItemId==='product-654321'),'existing purchase preserved');
 assert(run.stored.fanaticalLibraryItems.some(i=>i.sourceItemId==='product-123456'),'verified order committed');
 // The two paid bundles are independently verified and saved; the gift never stands in without its ID.
 const paidIds=['synthetic-paid-1-0','synthetic-paid-1-1','synthetic-paid-2-0','synthetic-paid-2-1'],paidItems=()=>structuredClone(run.stored.fanaticalLibraryItems.filter(i=>paidIds.includes(i.sourceItemId)).map(({firstSeenAt,...i})=>i));
 assert.deepEqual(run.stored.fanaticalLibraryItems.filter(i=>i.sourceItemId.startsWith('synthetic-paid-')).map(i=>i.sourceItemId).sort(),paidIds,'verified siblings committed');
 assert.equal(first.summary.scanDiagnostic.partialPurchasesSaved,1);assert.equal(first.summary.scanDiagnostic.partialProductRecordsSaved,4);assert.equal(first.summary.scanDiagnostic.partialProductRecordsPreviouslySaved,0);
 assert.equal(first.summary.scanDiagnostic.compatibility.components.categories['parentMissing'],1);assert.equal(run.stored.fanaticalLastScanAttempt.partialPurchasesSaved,1);
 assert(!run.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(giftOrder)),'unresolved order remains retryable');
 const savedPaid=paidItems();
 await new Promise(r=>setImmediate(r));const retried=await run.send(false);assert(retried.ok,retried.error);
 assert.equal(retried.summary.scanDiagnostic.partialProductRecordsPreviouslySaved,4,'a retry re-observes, it does not add');assert.deepEqual(paidItems(),savedPaid);
 list[1]=summaryFor(true);await new Promise(r=>setImmediate(r));
 const recovered=await run.send(false);assert(recovered.ok,recovered.error);
 assert.equal(recovered.summary.unresolvedOrders??0,0);assert.equal(recovered.summary.scanDiagnostic.compatibility.summaryRecovery.recovered,1);
 const ids=run.stored.fanaticalLibraryItems.map(i=>i.sourceItemId);
 for(const id of ['product-654321','product-123456','synthetic-paid-1-0','synthetic-paid-1-1','synthetic-paid-2-0','synthetic-paid-2-1'])assert(ids.includes(id),id);
 assert(!ids.includes(giftId)&&!run.stored.fanaticalLibraryItems.some(i=>/revealed|seasonal/i.test(i.title)),'gift never owned');
 assert.deepEqual(run.stored.rejectedPurchaseItems.map(i=>i.title),['Synthetic revealed game']);
 assert(run.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(giftOrder)));
 assert.deepEqual(paidItems(),savedPaid,'resolution neither duplicates nor changes the paid bundles saved earlier');
 const saved=structuredClone({items:run.stored.fanaticalLibraryItems,rejected:run.stored.rejectedPurchaseItems,history:run.stored.fanaticalHistoricalItems??[]});await new Promise(r=>setImmediate(r));
 const repeated=await run.send(false);assert(repeated.ok,repeated.error);
 assert.deepEqual({items:run.stored.fanaticalLibraryItems,rejected:run.stored.rejectedPurchaseItems,history:run.stored.fanaticalHistoricalItems??[]},saved);
});

// Full scans read order details in batches of 200; these histories need three batches.
const settle=()=>new Promise(resolve=>setImmediate(resolve));
// When each product was first saved differs between a batched and a single-run scan by design.
const libraryView=stored=>({items:stored.fanaticalLibraryItems.map(({firstSeenAt,...item})=>item),fingerprints:stored.fanaticalScannedOrderFingerprints,historical:(stored.fanaticalHistoricalItems??[]).map(entry=>entry.item.sourceItemId).sort(),mode:stored.fanaticalImportSummary?.scanMode,scanned:stored.fanaticalImportSummary?.ordersScanned});
const passKeys=stored=>Object.keys(stored).filter(key=>key==='fanaticalFullScanPass'||key.startsWith('fanaticalFullScanPart:'));
const detailPaths=run=>run.paths.filter(path=>/\/api\/user\/orders\/order-/u.test(path));
async function singleRunLibrary(history,pageOverrides){const single=harness({respond:history.respond,pageOverrides});const reply=await single.scan(true);assert.equal(reply.ordersScanned,history.orders.length);return libraryView(single.stored);}

test('a batched Full scan saves exactly what a single-run Full scan saves and leaves no progress records behind',async()=>{
 const history=longHistory(450),run=harness({respond:history.respond});
 const reply=await run.send(true);assert(reply.ok,reply.error);
 assert.equal(detailPaths(run).length,450,'every order detail read once');
 assert.deepEqual(libraryView(run.stored),await singleRunLibrary(history));
 assert.deepEqual(libraryView(run.stored).historical,['product-654321'],'the absent earlier purchase moves to history only after the complete pass');
 assert.equal(reply.summary.fullScanPass.batches,3);assert.equal(reply.summary.ordersScanned,450);assert.equal(reply.summary.completeCheckpointAdvanced,true);
 assert.deepEqual(passKeys(run.stored),[]);
});

test('an interrupted Full scan keeps verified batches, does not advance the complete checkpoint and resumes without rereading them',async()=>{
 const history=longHistory(450);let details=0,interrupt=true;
 const keyed=[history.orders[0],history.orders.at(-1)];
 for(const row of keyed)Object.assign(row.detail.items[0].bundles[0].games[0],{status:'fulfilled',drm:{steam:true}});
 const pageOverrides={Date:class extends Date{constructor(...args){super(...(args.length?args:['2026-11-19T00:00:00Z']));}}};
 const respond=async(path,options)=>{const url=new URL(path,'https://www.fanatical.com');if(url.pathname==='/api/user/orders'&&interrupt&&details>=200)return {status:401,data:null};if(url.pathname!=='/api/user/orders')details++;return history.respond(path,options);};
 const run=harness({respond,pageOverrides});
 const first=await run.send(true);assert.equal(first.ok,false);
 const saved=run.stored.fanaticalLibraryItems.map(item=>item.sourceItemId);
 assert.equal(saved.length,201,'200 verified purchases saved beside the earlier one');assert(saved.includes('product-654321'),'earlier purchase kept');
 assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary,'complete checkpoint not advanced');
 assert.equal(run.stored.fanaticalLastScanAttempt.status,'incomplete');
 assert.equal(run.stored.fanaticalFullScanPass.done.length,200);assert.equal(run.stored.fanaticalFullScanPass.parts,1);
 const navigation=()=>run.stored.fanaticalOrderNavigation?.[run.stored.fanaticalAccountId];
 const routes=history.orders.map(row=>[fingerprint(row.detail._id),row.detail._id]);
 const completed=new Set(run.stored.fanaticalFullScanPass.done);
 assert.deepEqual(navigation(),Object.fromEntries(routes.filter(([ref])=>completed.has(ref))));
 assert.equal(Object.keys(navigation()).length,200,'each committed order can be opened, including non-key purchases');
 interrupt=false;await settle();run.paths.length=0;
 const resumed=await run.send(true);assert(resumed.ok,resumed.error);
 assert.equal(detailPaths(run).length,250,'only the remaining orders are read');
 assert.deepEqual(libraryView(run.stored),await singleRunLibrary(history,pageOverrides));
 assert.deepEqual(passKeys(run.stored),[]);
 assert.deepEqual(navigation(),Object.fromEntries(routes));
 const before=structuredClone(libraryView(run.stored));await settle();
 const quick=await run.send(false);assert(quick.ok,quick.error);assert.deepEqual(libraryView(run.stored).items,before.items,'repeat scan is idempotent');
});

test('an unreadable order ends the pass as a partial import, keeps every verified batch and is the only order retried',async()=>{
 const history=longHistory(450),broken=history.orders[300].detail,good=structuredClone(broken);broken.items=[];
 const run=harness({respond:history.respond});
 const first=await run.send(true);assert(first.ok,first.error);
 assert.equal(first.summary.verifiedPurchasesSaved,449);assert.equal(first.summary.unresolvedOrders,1);assert.equal(first.summary.completeCheckpointAdvanced,false);
 assert.equal(run.stored.fanaticalLibraryItems.length,450,'449 verified purchases plus the earlier one; nothing retired');
 assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);
 assert.equal(detailPaths(run).filter(path=>path.endsWith(broken._id)).length,1,'a failed order is not requested again in the same run');
 Object.assign(broken,good);await settle();run.paths.length=0;
 const retried=await run.send(true);assert(retried.ok,retried.error);
 assert.deepEqual(detailPaths(run).map(path=>path.split('/').at(-1)),[broken._id]);
 assert.deepEqual(libraryView(run.stored),await singleRunLibrary(history));assert.deepEqual(passKeys(run.stored),[]);
});

test('lost pass records and account changes start a fresh pass without duplicating purchases; clearing removes saved progress',async()=>{
 const history=longHistory(450);let details=0,interrupt=true;
 const respond=async(path,options)=>{const url=new URL(path,'https://www.fanatical.com');if(url.pathname==='/api/user/orders'&&interrupt&&details>=200)return {status:401,data:null};if(url.pathname!=='/api/user/orders')details++;return history.respond(path,options);};
 const run=harness({respond});
 assert.equal((await run.send(true)).ok,false);
 delete run.stored.fanaticalFullScanPass;interrupt=false;await settle();run.paths.length=0;
 assert((await run.send(true)).ok);assert.equal(detailPaths(run).length,450);
 const expected=await singleRunLibrary(history);assert.deepEqual(libraryView(run.stored),expected,'re-reading committed orders adds no duplicates');
 interrupt=true;details=0;await settle();assert.equal((await run.send(true)).ok,false);
 run.stored.fanaticalFullScanPass.accountId='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';interrupt=false;await settle();run.paths.length=0;
 assert((await run.send(true)).ok);assert.equal(detailPaths(run).length,450,'a pass from another account is not resumed');
 assert.deepEqual(libraryView(run.stored).items,expected.items);
 interrupt=true;details=0;await settle();assert.equal((await run.send(true)).ok,false);assert(passKeys(run.stored).length>=2);
 const cleared=await run.store('clear',[],`chrome-extension://${'a'.repeat(32)}/src/options.html`);assert.equal(cleared.ok,true,cleared.error);
 assert.deepEqual(passKeys(run.stored),[]);
});

test('Full-scan progress messages count every batch and say that checked purchases were kept',async()=>{
 const history=longHistory(450);let details=0,interrupt=true;
 const respond=async(path,options)=>{const url=new URL(path,'https://www.fanatical.com');if(url.pathname==='/api/user/orders'&&interrupt&&details>=200)return {status:401,data:null};if(url.pathname!=='/api/user/orders')details++;return history.respond(path,options);};
 const run=harness({respond}),failed=await run.send(true);
 assert.equal(failed.ok,false);assert.match(failed.error,/200 purchases already checked in this Full scan were saved; run Rescan all purchases again to continue/);
 const other=longHistory(450);other.orders[300].detail.items=[];const partial=await harness({respond:other.respond}).send(true);
 assert.equal(partial.summary.addedProducts,449,'added items cover every batch');assert.match(partial.summary.failureExplanation,/unreadable/,'the real failure explains the partial pass');
});

test('a Full-scan batch that verifies nothing ends the pass instead of reading the remaining batches',async()=>{
 const history=longHistory(650);let details=0;
 const respond=async(path,options)=>{const url=new URL(path,'https://www.fanatical.com');if(url.pathname!=='/api/user/orders'&&++details>200)return {status:404,data:null};return history.respond(path,options);};
 const run=harness({respond}),reply=await run.send(true);assert(reply.ok,reply.error);
 assert.equal(reply.summary.verifiedPurchasesSaved,200);assert.equal(reply.summary.unresolvedOrders,450);assert.equal(reply.summary.completeCheckpointAdvanced,false);
 assert.equal(details,400,'the stalled second batch ends the pass; the third is never read');
 assert.equal(run.stored.fanaticalFullScanPass.done.length,200,'the pass stays open for the next Full scan');
});

test('a failure before the first batch or just before reconciliation never removes saved ownership',async()=>{
 const history=longHistory(450);
 const rejected=harness({respond:()=>({status:401,data:null})});
 assert.equal((await rejected.send(true)).ok,false);
 assert.deepEqual(rejected.stored.fanaticalLibraryItems,rejected.before.fanaticalLibraryItems);
 assert.deepEqual(passKeys(rejected.stored),[]);
 let rejectFinal=true;
 const run=harness({respond:history.respond,onSet:changes=>{
   if(rejectFinal&&changes.fanaticalImportSummary?.scanMode==='full'&&changes.fanaticalHistoricalItems?.length)throw Error('Synthetic rejection of final write');
 }});
 assert.equal((await run.send(true)).ok,false);
 assert.equal(run.stored.fanaticalLibraryItems.length,451);
 assert(run.stored.fanaticalLibraryItems.some(item=>item.sourceItemId==='product-654321'));
 assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);
 assert.equal(run.stored.fanaticalFullScanPass.done.length,450,'already verified details remain recoverable');
 const backup=await run.store('backup',[],`chrome-extension://${'a'.repeat(32)}/src/options.html`);
 assert(backup.ok,backup.error);
 const restored=harness({respond:history.respond});
 assert((await restored.store('restore',[backup.result],`chrome-extension://${'a'.repeat(32)}/src/options.html`)).ok);
 assert.deepEqual(restored.stored.fanaticalLibraryItems,run.stored.fanaticalLibraryItems);
 assert.deepEqual(passKeys(restored.stored),[]);
 rejectFinal=false;await settle();run.paths.length=0;
 assert((await run.send(true)).ok);
 assert.equal(detailPaths(run).length,0);
 assert.deepEqual(libraryView(run.stored),await singleRunLibrary(history));
});

test('a restore queued behind a verified batch cannot attach that batch to a replacement library',async()=>{
 const history=longHistory(450),replacementId='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
 const optionsUrl=`chrome-extension://${'a'.repeat(32)}/src/options.html`;
 let restoration,backup;
 const run=harness({respond:history.respond,onSet:changes=>{
   if(!restoration&&changes.fanaticalLibraryItems?.length===201)restoration=run.store('restore',[{...backup,accountId:replacementId}],optionsUrl);
 }});
 const result=await run.store('backup',[],optionsUrl);assert(result.ok,result.error);backup=result.result;
 const scan=await run.send(true);assert.equal(scan.ok,false);
 assert((await restoration).ok);
 assert.equal(run.stored.fanaticalAccountId,replacementId);
 assert.deepEqual(run.stored.fanaticalLibraryItems,backup.items,'the replacement contains exactly its own backup records');
 assert.deepEqual(passKeys(run.stored),[]);
 assert.equal(detailPaths(run).length,200,'no second batch in the replacement account');
});

test('switching accounts between Full-scan batches stops the pass and keeps earlier batches in their original account',async()=>{
 const history=longHistory(450),otherId='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
 let switched;
 const run=harness({respond:history.respond,initial:{fanaticalProfileArchives:[{accountId:otherId,profileLabel:'other',items:[],historicalItems:[]}]},onSet:changes=>{
   if(!switched&&changes.fanaticalFullScanPass?.parts===1)switched=run.store('selectProfile',[{profileLabel:'other',expectedActiveLabel:'fixture',confirmed:true}]);
 }});
 assert.equal((await run.send(true)).ok,false);
 assert((await switched).ok);
 assert.equal(run.stored.fanaticalAccountId,otherId);
 assert.deepEqual(run.stored.fanaticalLibraryItems,[]);
 assert.equal(run.stored.fanaticalProfileArchives.find(account=>account.profileLabel==='fixture').items.length,201);
 assert.equal(detailPaths(run).length,200);
});

test('Pause stops a Full scan between batches, keeps verified purchases and Continue reads only the rest',async()=>{
 const history=longHistory(450);let requested=false,during=null;
 const run=harness({respond:history.respond,onSet:async changes=>{
   if(!requested&&changes.fanaticalFullScanPass){requested=true;during=run.control('pause');}
 }});
 const paused=await run.send(true);assert(paused.ok,paused.error);await settle();
 assert.equal(paused.summary.stopped,'paused');
 assert.equal((await during).result.running,true);
 assert.equal(detailPaths(run).length,200,'the batch being read finishes; no further batch starts');
 assert.equal(run.stored.fanaticalLibraryItems.filter(item=>/^product-\d{6}$/u.test(item.sourceItemId)&&item.sourceItemId!=='product-654321').length,200,'verified purchases are saved');
 assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary,'the complete-scan checkpoint is not advanced');
 assert.equal(run.stored.fanaticalLastScanAttempt.verifiedPurchasesSaved,200,'the last attempt reports the whole pass');
 const state=(await run.control('state')).result;
 assert.equal(state.running,false);assert.equal(state.unfinished.verifiedOrders,200);assert.equal(state.unfinished.batches,1);
 assert(!/order-0|product-0/u.test(JSON.stringify(state)),'status carries counts only');
 run.paths.length=0;
 const resumed=await run.send(true);assert(resumed.ok,resumed.error);
 assert.equal(resumed.summary.stopped,undefined);
 assert.equal(detailPaths(run).length,250,'Continue reads only orders not yet verified');
 assert.deepEqual(passKeys(run.stored),[]);
 assert.deepEqual(libraryView(run.stored),await singleRunLibrary(history));
});

test('Cancel discards the unfinished Full scan but never the purchases it saved',async()=>{
 const history=longHistory(450);let requested=false;
 const run=harness({respond:history.respond,onSet:async changes=>{
   if(!requested&&changes.fanaticalFullScanPass){requested=true;run.control('cancel');}
 }});
 const cancelled=await run.send(true);assert(cancelled.ok,cancelled.error);await settle();
 assert.equal(cancelled.summary.stopped,'cancelled');
 assert.equal(detailPaths(run).length,200);
 assert.deepEqual(passKeys(run.stored),[],'the unfinished progress is discarded');
 assert.equal(run.stored.fanaticalLibraryItems.filter(item=>/^product-\d{6}$/u.test(item.sourceItemId)&&item.sourceItemId!=='product-654321').length,200,'verified purchases stay');
 assert(run.stored.fanaticalLibraryItems.some(item=>item.sourceItemId==='product-654321'),'earlier purchases stay');
 assert.deepEqual(run.stored.fanaticalImportSummary,run.before.fanaticalImportSummary);
 assert.equal((await run.control('state')).result.unfinished,null);
});

test('Discard needs no running scan, keeps saved purchases, and stop requests need a running Full scan',async()=>{
 const history=longHistory(450);let requested=false;
 const run=harness({respond:history.respond,onSet:async changes=>{
   if(!requested&&changes.fanaticalFullScanPass){requested=true;const busy=await run.control('discard');assert.equal(busy.ok,false);run.control('pause');}
 }});
 assert((await run.send(true)).ok);await settle();
 const items=structuredClone(run.stored.fanaticalLibraryItems);
 assert.equal((await run.control('pause')).ok,false,'nothing to pause');
 assert.equal((await run.control('discard')).ok,true);
 assert.deepEqual(passKeys(run.stored),[]);
 assert.deepEqual(run.stored.fanaticalLibraryItems,items);
 assert.equal((await run.control('unknown')).ok,false);
});

test('a scan records when each new product was first saved and never stamps purchases saved earlier',async()=>{
 const history=longHistory(3);
 const run=harness({respond:history.respond});
 const before=Date.now();
 assert((await run.send(false)).ok);
 const added=run.stored.fanaticalLibraryItems.filter(item=>/^product-00000\d$/u.test(item.sourceItemId));
 assert.equal(added.length,3);
 for(const item of added)assert(Date.parse(item.firstSeenAt)>=before-1000,'new products get the scan time');
 const earlier=run.stored.fanaticalLibraryItems.find(item=>item.sourceItemId==='product-654321');
 assert.equal(earlier.firstSeenAt,undefined,'a product saved before this was recorded is not given a time');
 const first=Object.fromEntries(added.map(item=>[item.sourceItemId,item.firstSeenAt]));
 await settle();
 assert((await run.send(true)).ok);
 for(const item of run.stored.fanaticalLibraryItems.filter(item=>first[item.sourceItemId]))assert.equal(item.firstSeenAt,first[item.sourceItemId],'a rescan keeps the first time');
 const backup=await run.store('backup',[],`chrome-extension://${'a'.repeat(32)}/src/options.html`);
 assert.equal(backup.result.items.find(item=>first[item.sourceItemId]).firstSeenAt,Object.values(first)[0],'backups keep it');
});

// Item-level fault isolation through the real worker, writer and storage.
// Two bundles (one bought twice), two pick-and-mix purchases, an unrecognized
// product structure C and a malformed promotional component in one order.
function componentOrder(id,{c='unknown',promo=true}={}){
  const leaf=(i,n,type='game')=>({_id:i,name:n,type}),pick=(i,n,g)=>({_id:i,name:n,type:'game',bundles:[],pickAndMix:g});
  const A1={_id:'cmp-bundle-a1',name:'Component bundle A one',bundles:[{games:[leaf('cmp-a1-first','Component A one first'),leaf('cmp-a1-second','Component A one second')]}]};
  const A2={_id:'cmp-bundle-a2',name:'Component bundle A two',bundles:[{games:[leaf('cmp-a2-first','Component A two first','book')]}]};
  const B1=[pick('cmp-b1-first','Component pick one first','Component mix one'),pick('cmp-b1-second','Component pick one second','Component mix one')],B2=[pick('cmp-b2-first','Component pick two first','Component mix two')];
  const C=c==='unknown'?{_id:'cmp-type-c',name:'Component type C',widgets:[{_id:'cmp-c-product',name:'Component C product'}]}:{_id:'cmp-type-c',name:'Component type C',bundles:[{games:[leaf('cmp-c-product','Component C product')]}]};
  const sparse=p=>({_id:p._id,name:p.name,bundles:[]});
  return {
    summary:{_id:id,status:'COMPLETE',date:'2026-11-12',items:[sparse(A1),sparse(A1),{name:'Component mix one',bundles:[]},{name:C.name,widgets:[{name:'Component C product'}]},sparse(A2),{name:'Component mix two',bundles:[]},...(promo?[{isFreeProduct:true,mystery:true,bundles:[]}]:[])]},
    detail:{_id:id,status:'COMPLETE',date:'2026-11-12',items:[A1,structuredClone(A1),...B1,C,A2,...B2,...(promo?[{_id:'cmp-promo',isFreeProduct:true,mystery:true,bundles:{}}]:[])]}
  };
}
const verifiedComponents=['cmp-a1-first','cmp-a1-second','cmp-a2-first','cmp-b1-first','cmp-b1-second','cmp-b2-first'];
const componentItems=stored=>structuredClone(stored.fanaticalLibraryItems.filter(i=>i.sourceItemId.startsWith('cmp-')).sort((a,b)=>a.sourceItemId.localeCompare(b.sourceItemId)));

test('component isolation: a partial order saves its verified bundles and pick-and-mix purchases, stays retryable and recovers C without duplicates',async()=>{
  const id='cmp-order-critical',order=componentOrder(id),list=[summary,order.summary],details={[orderId]:detail,[id]:order.detail};
  const run=harness({list,details,initial:{mediaTypeOverrides:{'product-654321':'comic'}}}),before=structuredClone(run.before);
  const first=await run.send(true);assert(first.ok,first.error);const report=first.summary.scanDiagnostic;
  // Verified components are admitted with their purchase identity and quantity.
  assert.equal(first.summary.outcome,'partial-extraction');assert.equal(first.summary.verifiedPurchasesSaved,1);assert.equal(first.summary.unresolvedOrders,1);
  assert.deepEqual(componentItems(run.stored).map(i=>i.sourceItemId),[...verifiedComponents].sort());
  const a1=run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='cmp-a1-first');
  assert.deepEqual(a1.purchaseOrigins.map(o=>[o.purchaseRef,o.bundle.sourceItemId,o.quantity]),[[fingerprint(id),'cmp-bundle-a1',2]]);
  assert.equal(run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='cmp-b1-first').purchaseOrigins[0].quantity,1);
  assert(!run.stored.fanaticalLibraryItems.some(i=>['cmp-c-product','cmp-promo'].includes(i.sourceItemId)));
  // The order stays incomplete and retryable; nothing else changed.
  assert.deepEqual(run.stored.fanaticalScannedOrderFingerprints,[fingerprint(orderId)]);assert.deepEqual(run.stored.fanaticalImportSummary,before.fanaticalImportSummary);
  assert.equal(run.stored.fanaticalLastScanAttempt.completeCheckpointAdvanced,false);assert.equal(run.stored.fanaticalLastScanAttempt.partialPurchasesSaved,1);
  assert(run.stored.fanaticalLibraryItems.some(i=>i.sourceItemId==='product-654321'));assert.deepEqual(run.stored.mediaTypeOverrides,before.mediaTypeOverrides);
  // Saved components can open their order: its detail carried the same validated order ID.
  assert.equal(run.stored.fanaticalOrderNavigation[run.stored.fanaticalAccountId][fingerprint(id)],id);
  // The report states what was saved and what remains.
  assert.equal(report.partialPurchasesSaved,1);assert.equal(report.partialProductRecordsSaved,6);assert.equal(report.partialProductRecordsPreviouslySaved,0);assert.equal(report.completeCheckpointAdvanced,false);assert.equal(report.retryEligible,true);
  const c=report.compatibility.components;assert.equal(c.ordersFullyResolved,1);assert.equal(c.ordersPartiallyResolved,1);assert.equal(c.ordersUnresolved,0);assert.equal(c.componentsAdmitted,8);assert.equal(c.componentsUnresolved,3);assert.equal(c.unknownStructures,2);
  assert(!/cmp-|Component (bundle|pick|mix|type|C product|A )|PRIVATE/.test(JSON.stringify(report)),'the report carries counts, never titles or identities');
  // Repeated scans with C still unknown re-read the order and write nothing new.
  const saved=componentItems(run.stored);await new Promise(r=>setImmediate(r));run.paths.length=0;
  const repeated=await run.send(false);assert(repeated.ok,repeated.error);assert.deepEqual(run.paths.filter(p=>p!=='/api/user/orders'),['/api/user/orders/'+id]);
  assert.deepEqual(componentItems(run.stored),saved);assert.equal(repeated.summary.scanDiagnostic.partialProductRecordsPreviouslySaved,6);
  // A restarted worker on the same storage keeps the verified items and the unresolved state.
  const restarted=harness({list,details,initial:structuredClone(run.stored)});
  const afterRestart=await restarted.send(false);assert(afterRestart.ok,afterRestart.error);assert.deepEqual(componentItems(restarted.stored),saved);
  assert(!restarted.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(id)));
  // C becomes recognizable: it is recovered; the malformed promotion keeps the order partial.
  restarted.paths.length=0;details[id]=componentOrder(id,{c:'known'}).detail;await new Promise(r=>setImmediate(r));
  const recovered=await restarted.send(false);assert(recovered.ok,recovered.error);assert.equal(recovered.summary.outcome,'partial-extraction');
  const withC=componentItems(restarted.stored);assert.deepEqual(withC.filter(i=>i.sourceItemId!=='cmp-c-product'),saved,'earlier components unchanged');
  assert.deepEqual(withC.find(i=>i.sourceItemId==='cmp-c-product').purchaseOrigins.map(o=>[o.purchaseRef,o.quantity]),[[fingerprint(id),1]]);
  assert.equal(recovered.summary.scanDiagnostic.partialProductRecordsSaved,7);assert.equal(recovered.summary.scanDiagnostic.partialProductRecordsPreviouslySaved,6);
  // Every component resolves: the order completes and the checkpoint advances, with no duplicate.
  const complete=componentOrder(id,{c:'known',promo:false});list[1]=complete.summary;details[id]=complete.detail;await new Promise(r=>setImmediate(r));
  const done=await restarted.send(false);assert(done.ok,done.error);assert.equal(done.summary.outcome,'complete');
  assert(restarted.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(id)));assert.deepEqual(componentItems(restarted.stored),withC);
  restarted.paths.length=0;await new Promise(r=>setImmediate(r));assert((await restarted.send(false)).ok);assert.deepEqual(restarted.paths,['/api/user/orders']);assert.deepEqual(componentItems(restarted.stored),withC);
});

test('component isolation: backup and restore keep verified components without restoring skip authority, and accounts stay separate',async()=>{
  const id='cmp-order-backup',order=componentOrder(id),list=[summary,order.summary],details={[orderId]:detail,[id]:order.detail};
  const archived={accountId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',profileLabel:'Other account',items:[{source:'fanatical',sourceItemId:'cmp-a1-first',title:'Component A one first',mediaType:'game',bundle:{sourceItemId:'cmp-bundle-a1',title:'Component bundle A one'},purchaseOrigins:[{purchaseRef:fingerprint('other-account-order'),bundle:{sourceItemId:'cmp-bundle-a1',title:'Component bundle A one'},purchaseDate:null,quantity:1}]}],historicalItems:[]};
  const run=harness({list,details,initial:{fanaticalProfileArchives:[archived]}});
  assert((await run.send(true)).ok);assert.deepEqual(run.stored.fanaticalProfileArchives,[archived],'another account is never touched');
  const active=run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='cmp-a1-first');assert.deepEqual(active.purchaseOrigins.map(o=>o.purchaseRef),[fingerprint(id)]);
  const saved=componentItems(run.stored),url='chrome-extension://'+'a'.repeat(32)+'/src/options.html';
  const backup=(await run.store('backup',[],url)).result;assert(!JSON.stringify(backup).includes('partialPurchasesSaved'));
  const fresh=harness({list,details,initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});
  assert.equal((await fresh.store('restore',[backup],url)).ok,true);
  assert.deepEqual(componentItems(fresh.stored),saved);assert.deepEqual(fresh.stored.fanaticalScannedOrderFingerprints,[],'restore never restores completion');
  const after=await fresh.send(true,{useSavedAccount:true});assert(after.ok,after.error);assert.equal(after.summary.outcome,'partial-extraction');
  assert.deepEqual(componentItems(fresh.stored),saved);assert(!fresh.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(id)));
});

test('a Full-scan batch whose orders are only partly readable is progress, not a stalled batch',async()=>{
  const history=longHistory(450);let details=0;
  for(const entry of history.orders.slice(200,400))entry.detail.items.push({_id:'unknown-'+entry.detail._id,name:'Unknown purchase type',widgets:[]});
  const respond=async(path,options)=>{if(new URL(path,'https://www.fanatical.com').pathname!=='/api/user/orders')details++;return history.respond(path,options);};
  const run=harness({respond}),reply=await run.send(true);assert(reply.ok,reply.error);
  assert.equal(details,450,'every batch is read once');assert.equal(reply.summary.verifiedPurchasesSaved,250);assert.equal(reply.summary.unresolvedOrders,200);
  assert.equal(run.stored.fanaticalLibraryItems.length,451,'verified components of partial orders are saved');assert.equal(Object.keys(run.stored.fanaticalComponentScopes).length,200,'each partly read order keeps its recovery scope across batches');assert.equal(reply.summary.completeCheckpointAdvanced,false);
});

// Hierarchical fault isolation through the real worker, writer and storage:
// a ten-item purchased bundle with one malformed product.
function tenItemOrder(id,{bad=[4]}={}){
  const games=Array.from({length:10},(_,i)=>bad.includes(i)?{name:'Ten broken '+i,type:'game'}:{_id:`ten-product-${i}`,name:`Ten product ${i}`,type:'game'});
  const parent={_id:'ten-bundle-id',name:'Ten bundle',bundles:[{games}]};
  return {summary:{_id:id,status:'COMPLETE',date:'2026-11-15',items:[{_id:parent._id,name:parent.name,bundles:[]}]},detail:{_id:id,status:'COMPLETE',date:'2026-11-15',items:[parent]}};
}
const tenItems=stored=>structuredClone(stored.fanaticalLibraryItems.filter(i=>i.sourceItemId.startsWith('ten-product-')).sort((a,b)=>a.sourceItemId.localeCompare(b.sourceItemId)));

test('hierarchical isolation: a ten-item bundle saves nine products, tracks one, survives retry and restart, and recovers the tenth without changing the nine',async()=>{
  const id='ten-order-1',fp=fingerprint(id),partly=tenItemOrder(id),list=[summary,partly.summary],details={[orderId]:detail,[id]:partly.detail};
  const run=harness({list,details,initial:{mediaTypeOverrides:{'ten-product-0':'software'}}});
  const first=await run.send(true);assert(first.ok,first.error);const report=first.summary.scanDiagnostic;
  assert.deepEqual(tenItems(run.stored).map(i=>i.sourceItemId),[0,1,2,3,5,6,7,8,9].map(i=>'ten-product-'+i),'nine saved');
  assert(tenItems(run.stored).every(i=>i.purchaseOrigins.length===1&&i.purchaseOrigins[0].purchaseRef===fp&&i.purchaseOrigins[0].bundle.sourceItemId==='ten-bundle-id'&&i.purchaseOrigins[0].quantity===1));
  assert.equal(run.stored.fanaticalLibraryItems.find(i=>i.sourceItemId==='ten-product-0').manualMediaType,'software','a user correction applies to the saved product');
  // One unresolved component, bundle incomplete, order incomplete, no checkpoint.
  assert.deepEqual(run.stored.fanaticalComponentScopes,{[fp]:{unresolved:1,bundles:[{bundle:'ten-bundle-id',admitted:9,unresolved:1}]}});
  assert(!run.stored.fanaticalScannedOrderFingerprints.includes(fp));assert.equal(run.stored.fanaticalLastScanAttempt.incompleteBundles,1);
  assert.equal(report.partialProductRecordsSaved,9);assert.equal(report.incompleteBundles,1);assert.equal(report.recoveryScopesRemaining,1);assert.equal(report.completeCheckpointAdvanced,false);
  const c=report.compatibility.components;assert.equal(c.bundlesPartiallyVerified,1);assert.equal(c.productsAdmittedFromPartialBundles,9);assert.equal(c.categories.childIdentity,1);assert.equal(c.bundlesFullyVerified,1,'the other order\'s bundle');
  assert(!/ten-|Ten |PRIVATE/.test(JSON.stringify(report)),'the report carries counts, never identities');
  // Repeat scans and a restarted worker change nothing.
  const nine=tenItems(run.stored);await new Promise(r=>setImmediate(r));
  const repeated=await run.send(false);assert(repeated.ok,repeated.error);assert.deepEqual(tenItems(run.stored),nine);assert.equal(repeated.summary.scanDiagnostic.partialProductRecordsPreviouslySaved,9);
  const restarted=harness({list,details,initial:structuredClone(run.stored)});
  assert((await restarted.send(false)).ok);assert.deepEqual(tenItems(restarted.stored),nine);assert.deepEqual(restarted.stored.fanaticalComponentScopes,run.stored.fanaticalComponentScopes);
  // The tenth product becomes readable: exactly one product is added, the nine are unchanged.
  details[id]=tenItemOrder(id,{bad:[]}).detail;await new Promise(r=>setImmediate(r));
  const recovered=await restarted.send(false);assert(recovered.ok,recovered.error);assert.equal(recovered.summary.outcome,'complete');
  const ten=tenItems(restarted.stored);assert.equal(ten.length,10);assert.deepEqual(ten.filter(i=>i.sourceItemId!=='ten-product-4'),nine);
  assert.deepEqual(restarted.stored.fanaticalComponentScopes,{});assert(restarted.stored.fanaticalScannedOrderFingerprints.includes(fp));
  restarted.paths.length=0;await new Promise(r=>setImmediate(r));assert((await restarted.send(false)).ok);// A sparse summary is always rechecked on Quick; the re-read changes nothing.
  assert.deepEqual(restarted.paths,['/api/user/orders','/api/user/orders/'+id]);assert.deepEqual(tenItems(restarted.stored),ten);assert.deepEqual(restarted.stored.fanaticalComponentScopes,{});
});

test('hierarchical isolation: backup, restore and account switching keep the nine products and reset recovery scopes without false completion',async()=>{
  const id='ten-order-2',fp=fingerprint(id),partly=tenItemOrder(id,{bad:[0,9]}),list=[summary,partly.summary],details={[orderId]:detail,[id]:partly.detail};
  const other={accountId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',profileLabel:'other',items:[],historicalItems:[]};
  const run=harness({list,details,initial:{fanaticalProfileArchives:[other]}});assert((await run.send(true)).ok);const eight=tenItems(run.stored);assert.equal(eight.length,8);
  // Switching accounts never carries one account's recovery scope to another; switching back keeps the products.
  const switchUrl='chrome-extension://'+'a'.repeat(32)+'/src/options.html';
  assert.equal((await run.store('selectProfile',[{profileLabel:'other',expectedActiveLabel:'fixture',confirmed:true}],switchUrl)).ok,true);assert.deepEqual(run.stored.fanaticalComponentScopes,{});assert.deepEqual(tenItems(run.stored),[]);
  assert.equal((await run.store('selectProfile',[{profileLabel:'fixture',expectedActiveLabel:'other',confirmed:true}],switchUrl)).ok,true);assert.deepEqual(tenItems(run.stored),eight);assert(!run.stored.fanaticalScannedOrderFingerprints.includes(fp));
  const url='chrome-extension://'+'a'.repeat(32)+'/src/options.html',backup=(await run.store('backup',[],url)).result;assert(!JSON.stringify(backup).includes('fanaticalComponentScopes'));
  const fresh=harness({list,details,initial:{fanaticalLibraryItems:[],fanaticalImportSummary:null}});assert.equal((await fresh.store('restore',[backup],url)).ok,true);
  assert.deepEqual(tenItems(fresh.stored),eight);assert.deepEqual(fresh.stored.fanaticalComponentScopes,{});assert(!fresh.stored.fanaticalScannedOrderFingerprints.includes(fp));
  const again=await fresh.send(true,{useSavedAccount:true});assert(again.ok,again.error);assert.deepEqual(tenItems(fresh.stored),eight);assert.equal(fresh.stored.fanaticalComponentScopes[fp].bundles[0].unresolved,2);
});

test('a checked order containing only an excluded gift no longer invalidates the other orders of a partial scan',async()=>{
  const gift={_id:'gift-only-order',status:'COMPLETE',items:[{_id:'gift-only-parent',name:'Mystery gift',type:'game',isFreeProduct:true,mystery:true,bundles:[]}]};
  const broken={_id:'broken-only-order',status:'COMPLETE',items:[{_id:'broken-only-bundle',name:'Broken',bundles:[{games:[{name:'No ID'}]}]}]};
  const run=harness({list:[summary,gift,broken],details:{[orderId]:detail,[gift._id]:gift,[broken._id]:broken}});
  const reply=await run.send(true);assert(reply.ok,reply.error);assert.equal(reply.summary.outcome,'partial-extraction');
  assert(run.stored.fanaticalLibraryItems.some(i=>i.sourceItemId==='product-123456'),'the verified order is saved');
  assert(run.stored.fanaticalScannedOrderFingerprints.includes(fingerprint(gift._id)),'the gift-only order is checked');
  assert(!run.stored.fanaticalLibraryItems.some(i=>i.sourceItemId==='gift-only-parent'),'the gift is not owned');
});

test('Fanatical pages change only their display settings; the trusted companion ID is set only from extension pages', async()=>{
  const run=harness(),options='chrome-extension://'+'a'.repeat(32)+'/src/options.html',bundle='https://www.fanatical.com/en/bundle/synthetic',other='b'.repeat(32);
  // A page cannot make another installed extension the trusted companion, alone or mixed with a display setting.
  for(const url of [bundle,'https://www.fanatical.com/en/orders']){
    for(const updates of [{galacticLibraryExtensionId:other},{fanaticalShowNewItemsOnly:true,galacticLibraryExtensionId:other},{fanaticalShowDiagnostics:true},{galacticHamsterAppearance:{}},{},null,[]]){
      const reply=await run.store('patch',[updates],url);
      assert.equal(reply.ok,false,JSON.stringify(updates));assert.equal(reply.error,'Untrusted storage request.');
    }
    assert.equal((await run.store('unlink',[],url)).ok,false);
  }
  assert.equal(run.stored.galacticLibraryExtensionId,undefined);assert.equal(run.stored.fanaticalShowDiagnostics,undefined);
  // The settings content scripts save still work from a Fanatical page.
  for(const updates of [{fanaticalShowNewItemsOnly:true},{fanaticalCatalogueFilters:{}},{fanaticalSummaryPreferences:{minimized:true}}])
    assert.equal((await run.store('patch',[updates],bundle)).ok,true,JSON.stringify(updates));
  assert.equal(run.stored.fanaticalShowNewItemsOnly,true);
  // Pairing from Options keeps working: an extension page sets and removes the companion ID.
  assert.equal((await run.store('patch',[{galacticLibraryExtensionId:other,fanaticalShowDiagnostics:true}],options)).ok,true);
  assert.equal(run.stored.galacticLibraryExtensionId,other);assert.equal(run.stored.fanaticalShowDiagnostics,true);
  assert.equal((await run.store('unlink',[],options)).ok,true);assert.equal(run.stored.galacticLibraryExtensionId,undefined);
  // Another extension cannot use the extension-page route.
  assert.equal((await run.store('patch',[{galacticLibraryExtensionId:other}],options,other)).ok,false);
});
