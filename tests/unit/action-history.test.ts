import { expect, test, vi } from 'vitest';
import { collectActions, historyKey, readActions, recordActions } from '../../src/browser/action-history';
import type { ReplacementPlan } from '../../src/planning/replacement';
import type { ReplacementResult } from '../../src/execution/replacement';

const tab = {id:1,windowId:3,groupId:-1,index:0,incognito:false,url:'https://example.test/',audible:false,pinned:false};
const duplicate = {...tab,id:2,index:1,title:'Old page',url:'https://example.test/?utm=one'};
const baseline = {tabs:[tab,duplicate],groups:[]};
const plan: ReplacementPlan = {kind:'place', closureEligible:true,epoch:Symbol(),revision:1,configRevision:1,
  presentation:{kind:'preserve'}, destination:{kind:'unchanged'},winner:{tab},duplicates:[{tab:duplicate}],baseline};
const result: ReplacementResult = {kind:'stopped', phase:'closure',removedTabIds:[2],uncertainRemovalId:4};
test('records only the verified closure prefix and preserves the actual older URL', () => {
  expect(collectActions(plan,result)).toMatchObject([{kind:'closed',site:'example.test',title:'Old page',url:duplicate.url}]);
  expect(collectActions(plan,{...result,removedTabIds:[]})).toEqual([]);
  expect(collectActions(plan,{kind:'completed',closure:'ineligible',removedTabIds:[],placement:{kind:'unchanged',...tab,snapshot:baseline}})).toEqual([]);
});
test('context-specific limits survive fresh reads, skipped work leaves storage untouched', async () => {
  const data: Record<string,unknown> = {};
  const session = {get:vi.fn(async()=>structuredClone(data)),set:vi.fn(async(v:object)=>{Object.assign(data,structuredClone(v));})};
  await recordActions(session,plan,{...result,removedTabIds:[]});
  expect(session.get).not.toHaveBeenCalled();expect(session.set).not.toHaveBeenCalled();
  for(let i=0;i<15;i++) await recordActions(session,plan,result);
  await recordActions(session,{...plan,winner:{tab:{...tab,incognito:true}}},result);
  expect(await readActions(session,false)).toHaveLength(12);
  expect(await readActions(session,true)).toHaveLength(1);
  expect(new Set((await readActions(session,false)).map(row=>row.id)).size).toBe(12);
  data[historyKey(true)]={corrupt:true};
  await expect(recordActions(session,{...plan,winner:{tab:{...tab,incognito:true}}},result)).rejects.toThrow();
  expect(await readActions(session,false)).toHaveLength(12);
});
