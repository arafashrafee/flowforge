import { afterEach, beforeEach, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({find:vi.fn(),transaction:vi.fn(),query:vi.fn(),write:vi.fn()}));
vi.mock("@flowforge/db",async(original)=>({...await original<object>(),db:{workflowExecution:{findFirst:h.find},$transaction:h.transaction,$queryRaw:h.query,$executeRaw:h.write}}));
vi.mock("../src/http/admission-quota.js",()=>({authorizeHttpQuota:vi.fn(async()=>{}),releaseHttpAdmission:vi.fn(async()=>{}),HttpQuotaDenied:class extends Error {}}));
import {runDurableHttpAttempt} from "../src/http/durable-attempt.js";
afterEach(()=>vi.restoreAllMocks());
const ctx={executionId:crypto.randomUUID(),organizationId:crypto.randomUUID(),claimToken:crypto.randomUUID(),checkpointRevision:0};
const node=<T extends {kind:string}>(id:string,config:T)=>({id,type:config.kind,position:{x:0,y:0},data:{kind:config.kind,label:id,description:"",config}});
const graph={schemaVersion:1,nodes:[node("start",{kind:"manualTrigger",label:"Start",description:""}),node("http",{kind:"httpRequest",method:"GET",url:"https://api.example.com/health",headers:[],body:""})],edges:[{id:"a",source:"start",target:"http"}]};
const marker={version:2,phase:"httpStarted",steps:["start"],decisions:[],nextNodeId:"http",outputs:[],attempt:{id:crypto.randomUUID(),nodeId:"http",claimToken:ctx.claimToken,startedAt:"2000-01-01T00:00:00.000Z",deadlineAt:"2000-01-01T00:00:10.000Z"}};
const metadata={statusCode:200,ok:true,durationMs:1,bytesReceived:0};
beforeEach(()=>{
  vi.resetAllMocks();
  h.find.mockResolvedValue({...ctx,checkpoint:null,wakeAt:null,workflow:{organizationId:ctx.organizationId},publishedVersion:{workflowId:"workflow",content:graph},workflowId:"workflow",publishedVersionId:"published",input:{}});
  h.query.mockResolvedValue([{remaining:10000}]);h.write.mockResolvedValue(1);
  h.transaction.mockImplementation(async(callback)=>callback({$queryRaw:async()=>[{checkpoint:marker,checkpointRevision:1}],$executeRaw:h.write}));
});
it.each(["beforeCommit","afterCommitAckLoss"])("does not call transport on %s uncertainty",async(stage)=>{
  const transport=vi.fn(async()=>metadata);
  h.transaction.mockImplementation(async(callback)=>{
    if(stage==="afterCommitAckLoss") await callback({$queryRaw:async()=>[{checkpoint:marker,checkpointRevision:1}],$executeRaw:h.write});
    expect(transport).not.toHaveBeenCalled();throw Error("SECRET_COMMIT_CONNECTION");
  });
  const result=await runDurableHttpAttempt(ctx,transport);
  expect(result).toEqual({status:"admission_uncertain"});expect(transport).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain("SECRET");
});
it("waits for the admission transaction to confirm commit before a call",async()=>{
  let committed=false;
  const transport=vi.fn(async()=>{expect(committed).toBe(true);return metadata;});
  h.transaction.mockImplementation(async(callback)=>{
    const result=await callback({$queryRaw:async()=>[{checkpoint:marker,checkpointRevision:1}],$executeRaw:h.write});
    if (!committed) { expect(transport).not.toHaveBeenCalled(); committed=true; }
    return result;
  });
  expect(await runDurableHttpAttempt(ctx,transport)).toEqual({status:"waiting"});expect(transport).toHaveBeenCalledTimes(1);
  expect(h.transaction).toHaveBeenCalledTimes(2);
  for (const call of h.transaction.mock.calls) expect(call[1]).toMatchObject({isolationLevel:"ReadCommitted"});
});
it("never repeats transport after an uncertain result-commit acknowledgement",async()=>{
  h.transaction.mockResolvedValueOnce([{checkpoint:marker,checkpointRevision:1}]);
  h.write.mockRejectedValueOnce(Error("SECRET_RESULT_COMMIT_ACK")).mockResolvedValue(0);
  const transport=vi.fn(async()=>metadata);await runDurableHttpAttempt(ctx,transport);expect(transport).toHaveBeenCalledTimes(1);
});
it("does not send when ownership verification fails after admission commit",async()=>{
  h.transaction.mockResolvedValueOnce([{checkpoint:marker,checkpointRevision:1}]);h.query.mockResolvedValue([]);
  const transport=vi.fn(async()=>metadata);expect(await runDurableHttpAttempt(ctx,transport)).toEqual({status:"stale"});expect(transport).not.toHaveBeenCalled();
});
it("rechecks the DB-derived monotonic deadline at callback entry after a process pause",async()=>{
  let clock=0;vi.spyOn(performance,"now").mockImplementation(()=>clock);
  h.transaction.mockResolvedValueOnce([{checkpoint:marker,checkpointRevision:1}]);
  h.query.mockImplementation(async()=>{
    queueMicrotask(()=>queueMicrotask(()=>{clock=10001;}));
    return [{remaining:10000}];
  });
  const transport=vi.fn(async()=>metadata);await runDurableHttpAttempt(ctx,transport);
  expect(transport).not.toHaveBeenCalled();
});
