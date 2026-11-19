import "./integration/bootstrap";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job, Queue } from "bullmq";
import type { Prisma } from "@flowforge/db";
import { PrismaClient } from "@flowforge/db";
import { testDatabaseOwnerUrl, testDatabaseUrl } from "./integration/database";
process.env.DATABASE_URL = testDatabaseUrl();
const {db} = await import("@flowforge/db");
const owner = new PrismaClient({datasources:{db:{url:testDatabaseOwnerUrl()}}});
const {claimWorkflowExecution,processWorkflowExecutionJob,createGuardedWorkflowExecutionProcessor,completeClaimedExecution,suspendClaimedExecution,failClaimedExecution} = await import("../../worker/src/processors/workflow-execution.js");
const {runDurableHttpAttempt,recoverExpiredHttpAttempts} = await import("../../worker/src/http/durable-attempt.js");
const {dispatchDueWorkflowExecutions} = await import("../../worker/src/execution-reconciler.js");
const {HttpTargetPolicyError} = await import("../../worker/src/http/target-policy.js");

const node=<T extends {kind:string}>(id:string,config:T)=>({id,type:config.kind,position:{x:0,y:0},data:{kind:config.kind,label:id,description:"",config}});
const graph={schemaVersion:1,nodes:[node("start",{kind:"manualTrigger",label:"Start",description:""}),node("http",{kind:"httpRequest",method:"GET",url:"https://api.example.com/health",headers:[],body:""})],edges:[{id:"a",source:"start",target:"http"}]};
const metadata={statusCode:200,ok:true,durationMs:1,bytesReceived:4};
let organizationId:string, userId:string, workflowId:string, publishedVersionId:string;
const ids:string[]=[];
const versions:string[]=[];
let version=1;
const read=(id:string)=>db.workflowExecution.findUniqueOrThrow({where:{id}});
const job=(executionId:string)=>({data:{executionId}}) as Job;
async function create(content?:Prisma.InputJsonValue){
  let published=publishedVersionId;
  if(content){published=(await db.workflowPublished.create({data:{workflowId,publishedBy:userId,version:++version,content}})).id;versions.push(published);}
  const row=await db.workflowExecution.create({data:{organizationId,workflowId,publishedVersionId:published,triggeredById:userId,input:{}}}); ids.push(row.id); return row.id;
}
async function context(id:string){
  const claim=await claimWorkflowExecution(id); if(!claim.claimed) throw Error("fixture claim failed");
  return {executionId:id,organizationId,claimToken:claim.claimToken,checkpointRevision:(await read(id)).checkpointRevision};
}
beforeAll(async()=>{
  organizationId=(await db.organization.create({data:{name:"HTTP attempts"}})).id;
  userId=(await db.user.create({data:{email:`http-${crypto.randomUUID()}@integration.flowforge.test`,organizationId}})).id;
  workflowId=(await db.workflow.create({data:{name:"HTTP attempts",organizationId}})).id;
  publishedVersionId=(await db.workflowPublished.create({data:{workflowId,publishedBy:userId,version:1,content:graph}})).id;
  versions.push(publishedVersionId);
});
beforeEach(async()=>{
  for (const id of ["fleet", organizationId]) await owner.httpQuotaPolicy.upsert({where:{id},
    create:{id,organizationId:id === "fleet" ? null : id,enabled:true,concurrencyLimit:100,rateLimit:10000,windowSeconds:1},
    update:{enabled:true,concurrencyLimit:100,rateLimit:10000,windowSeconds:1}});
});
afterEach(async()=>{vi.restoreAllMocks();await owner.httpAdmission.deleteMany({where:{executionId:{in:ids}}});await db.workflowExecution.deleteMany({where:{id:{in:ids}}});});
afterAll(async()=>{
  await owner.httpQuotaPolicy.deleteMany({where:{id:organizationId}});
  await owner.httpQuotaPolicy.update({where:{id:"fleet"},data:{enabled:false}});
  await owner.$disconnect();
  await db.workflowPublished.deleteMany({where:{id:{in:versions}}});await db.workflow.deleteMany({where:{id:workflowId}});
  await db.user.deleteMany({where:{id:userId}});await db.organization.deleteMany({where:{id:organizationId}});
});
describe("durable HTTP admission with stub transport only",()=>{
  it("commits a pending marker visible on a separate read before invoking transport, then commits metadata",async()=>{
    const id=await create(), ctx=await context(id), started=(await read(id)).startedAt;
    const transport=vi.fn(async()=>{
      expect(await read(id)).toMatchObject({status:"RUNNING",checkpointRevision:1,checkpoint:{version:2,phase:"httpStarted",steps:["start"],nextNodeId:"http",attempt:{claimToken:ctx.claimToken,nodeId:"http"}}});
      return metadata;
    });
    expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"waiting"});
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await read(id)).toMatchObject({status:"QUEUED",checkpointRevision:2,claimToken:null,leaseExpiresAt:null,startedAt:started,checkpoint:{version:2,phase:"afterHttp",steps:["start","http"],nextNodeId:null,outputs:[{nodeId:"http",...metadata}]}});
    expect(await processWorkflowExecutionJob(job(id))).toMatchObject({status:"completed"});
  });
  it("admits only one of concurrent duplicate calls and never automatically replays",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    await Promise.all([runDurableHttpAttempt(ctx,transport),runDurableHttpAttempt(ctx,transport),runDurableHttpAttempt(ctx,transport)]);
    expect(transport).toHaveBeenCalledTimes(1);
    await runDurableHttpAttempt(ctx,transport);expect(transport).toHaveBeenCalledTimes(1);
  });
  it("fences generic completion and Delay writes while an admitted request is pending",async()=>{
    const id=await create(),ctx=await context(id);
    expect(await runDurableHttpAttempt(ctx,async()=>{
      expect(await completeClaimedExecution(id,ctx.claimToken)).toBe(false);
      expect(await failClaimedExecution(id,ctx.claimToken,"STALE","Stale failure.")).toBe(false);
      expect(await suspendClaimedExecution(id,ctx.claimToken,{steps:["start"],decisions:[],nextNodeId:null},1)).toBe(false);
      return metadata;
    })).toMatchObject({status:"waiting"});
  });
  it("retains output progress and startedAt through HTTP, Delay, restart and a second HTTP",async()=>{
    const wait=node("wait",{kind:"delay",amount:1,unit:"seconds"});
    const second=node("second",{kind:"httpRequest",method:"GET",url:"https://api.example.com/health",headers:[],body:""});
    const content={schemaVersion:1,nodes:[...graph.nodes,wait,second],edges:[...graph.edges,{id:"b",source:"http",target:"wait"},{id:"c",source:"wait",target:"second"}]};
    const id=await create(content),ctx=await context(id),started=(await read(id)).startedAt,transport=vi.fn(async()=>metadata);
    await runDurableHttpAttempt(ctx,transport);
    expect(await processWorkflowExecutionJob(job(id))).toMatchObject({status:"waiting"});
    expect(await read(id)).toMatchObject({checkpointRevision:3,startedAt:started,checkpoint:{version:2,phase:"afterDelay",steps:["start","http","wait"],outputs:[{nodeId:"http",...metadata}]}});
    await db.workflowExecution.update({where:{id},data:{wakeAt:new Date(0)}});
    const next=await context(id);await runDurableHttpAttempt(next,transport);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(await read(id)).toMatchObject({checkpointRevision:5,startedAt:started,checkpoint:{phase:"afterHttp",steps:["start","http","wait","second"],outputs:[{nodeId:"http",...metadata},{nodeId:"second",...metadata}]}});
    expect(await processWorkflowExecutionJob(job(id))).toMatchObject({status:"completed"});
  });
  it("fences a stale result against a changed checkpoint revision even with the same token",async()=>{
    const id=await create(),ctx=await context(id);
    const result=await runDurableHttpAttempt(ctx,async()=>{
      await db.workflowExecution.update({where:{id},data:{checkpointRevision:{increment:1}}});return metadata;
    });
    expect(result).toMatchObject({status:"stale"});expect((await read(id)).checkpoint).toMatchObject({phase:"httpStarted",outputs:[]});
  });
  it("aborts on ownership loss even when a transport ignores completion",async()=>{
    const id=await create(),ctx=await context(id);
    let aborted=false;
    const result=await runDurableHttpAttempt(ctx,async(_config,signal)=>{
      await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
      await new Promise<void>((resolve)=>signal.addEventListener("abort",()=>{aborted=true;resolve();},{once:true}));return metadata;
    });
    expect(aborted).toBe(true);expect(result.status).toBe("stale");
    await recoverExpiredHttpAttempts(id);expect((await read(id)).errorCode).toBe("HTTP_OUTCOME_UNKNOWN");
  });
  it("does not admit on pre-cancellation or a worker clock far in the future",async()=>{
    const id=await create(),ctx=await context(id),controller=new AbortController(),transport=vi.fn(async()=>metadata);
    controller.abort();await runDurableHttpAttempt(ctx,transport,controller.signal);expect(transport).not.toHaveBeenCalled();
    vi.spyOn(Date,"now").mockReturnValue(Date.now()+86400000*365);
    expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"waiting"});expect(transport).toHaveBeenCalledTimes(1);
  });
  it("reconciliation terminalizes pending ambiguity without attempting Redis delivery",async()=>{
    const id=await create(),ctx=await context(id),enqueue=vi.fn(async(id:string)=>id);
    await runDurableHttpAttempt(ctx,async()=>{
      // Make both lease expiry and outbox eligibility explicit: Prisma fixture
      // timestamps can be ahead of the PostgreSQL clock on Docker Desktop.
      await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0),nextDispatchAt:new Date(0)}});
      await dispatchDueWorkflowExecutions({} as Queue,{enqueue});return metadata;
    });
    expect(enqueue.mock.calls.filter((args)=>args[0]===id)).toHaveLength(0);
    expect((await read(id)).errorCode).toBe("HTTP_OUTCOME_UNKNOWN");
  });
  it.each([null,{}, {version:3,phase:"afterHttp"}])("rejects corrupt resumed progress %# without calling transport",async(checkpoint)=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    if(checkpoint===null)await db.$executeRaw`UPDATE "WorkflowExecution" SET "checkpoint"='null'::jsonb,"checkpointRevision"=1,"wakeAt"=statement_timestamp() AT TIME ZONE 'UTC' WHERE "id"=${id}`;
    else await db.workflowExecution.update({where:{id},data:{checkpoint,checkpointRevision:1,wakeAt:new Date(0)}});
    await runDurableHttpAttempt({...ctx,checkpointRevision:1},transport);expect(transport).not.toHaveBeenCalled();
    expect((await read(id)).errorCode).toBe("INVALID_CHECKPOINT");
  });
  it.each(["beforeAdmission","afterAdmission","afterStubSuccess"])("recovers a real SIGKILL at %s without replaying an admitted attempt",async(phase)=>{
    const id=await create();
    const script=`
      const {claimWorkflowExecution}=await import('./src/processors/workflow-execution.ts');
      const {runDurableHttpAttempt}=await import('./src/http/durable-attempt.ts');
      const claim=await claimWorkflowExecution(${JSON.stringify(id)});
      if(!claim.claimed)throw Error('FIXTURE_CLAIM_FAILED');
      if(${JSON.stringify(phase)}==='beforeAdmission')process.kill(process.pid,'SIGKILL');
      await runDurableHttpAttempt({executionId:${JSON.stringify(id)},organizationId:${JSON.stringify(organizationId)},claimToken:claim.claimToken,checkpointRevision:0},async()=>{
        process.stdout.write(${JSON.stringify(phase)}+'\\n',()=>process.kill(process.pid,'SIGKILL'));return await new Promise(()=>{});
      });
    `;
    const child=spawn(process.execPath,["--import","tsx","--input-type=module","--eval",script],{cwd:fileURLToPath(new URL("../../worker",import.meta.url)),env:{...process.env,TSX_DISABLE_CACHE:"1"},stdio:["ignore","pipe","pipe"]});
    const output:string[]=[];child.stdout.on("data",(data)=>output.push(String(data)));child.stderr.resume();
    const timer=setTimeout(()=>child.kill("SIGTERM"),10000);
    const exited=await new Promise<{code:number|null;signal:NodeJS.Signals|null}>((resolve,reject)=>{child.on("error",reject);child.on("exit",(code,signal)=>resolve({code,signal}));});
    clearTimeout(timer);expect(exited.signal).toBe("SIGKILL");
    const saved=await read(id);expect(saved.checkpointRevision).toBe(phase==="beforeAdmission"?0:1);
    expect(await db.httpAdmission.count({where:{executionId:id,releasedAt:null}})).toBe(phase==="beforeAdmission"?0:1);
    expect(output.join("")).toBe(phase==="beforeAdmission"?"":`${phase}\n`);
    await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
    const transport=vi.fn(async()=>metadata);
    if(phase==="beforeAdmission")await runDurableHttpAttempt(await context(id),transport);
    else {
      expect(await claimWorkflowExecution(id)).toMatchObject({claimed:false,status:"failed"});
      await runDurableHttpAttempt({executionId:id,organizationId,claimToken:saved.claimToken,checkpointRevision:1},transport);
      expect((await read(id)).errorCode).toBe("HTTP_OUTCOME_UNKNOWN");
    }
    expect(transport).toHaveBeenCalledTimes(phase==="beforeAdmission"?1:0);
    expect((await read(id)).startedAt).toEqual(saved.startedAt);
    expect(await db.httpAdmission.count({where:{executionId:id,releasedAt:null}})).toBe(0);
    expect(await db.httpAdmission.count({where:{executionId:id}})).toBe(1);
  });
  it("fails an expired pending marker before any new claim or transport call",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>{
      await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
      expect(await claimWorkflowExecution(id)).toMatchObject({claimed:false,status:"failed"});return metadata;
    });
    await runDurableHttpAttempt(ctx,transport);
    expect(await read(id)).toMatchObject({status:"FAILED",errorCode:"HTTP_OUTCOME_UNKNOWN",checkpointRevision:1});
    await processWorkflowExecutionJob(job(id));expect(transport).toHaveBeenCalledTimes(1);
  });
  it("does not admit with a stale revision, wrong tenant, expired lease or less than 15s remaining",async()=>{
    for(const patch of [{checkpointRevision:1},{organizationId:crypto.randomUUID()}]){
      const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
      await runDurableHttpAttempt({...ctx,...patch},transport);expect(transport).not.toHaveBeenCalled();
    }
    for(const seconds of [0,14]){
      const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
      await db.$executeRaw`UPDATE "WorkflowExecution" SET "leaseExpiresAt" = (statement_timestamp() AT TIME ZONE 'UTC') + ${seconds} * INTERVAL '1 second' WHERE "id"=${id}`;
      await runDurableHttpAttempt(ctx,transport);expect(transport).not.toHaveBeenCalled();
    }
  });
  it("never persists stub error details or unsupported response fields",async()=>{
    for(const transport of [async()=>{throw Error("SECRET_URL_PASSWORD");},async()=>({...metadata,headers:"SECRET_URL_PASSWORD"})]){
      const id=await create(),ctx=await context(id);await runDurableHttpAttempt(ctx,transport);
      const row=await read(id);expect(row.status).toBe("FAILED");expect(JSON.stringify(row)).not.toContain("SECRET_URL_PASSWORD");
    }
  });
  it("preserves only known static transport error codes",async()=>{
    const id=await create(),ctx=await context(id);
    await runDurableHttpAttempt(ctx,async()=>{throw Object.assign(new HttpTargetPolicyError("HTTP_DNS_FAILED"),{message:"SECRET_RAW_ERROR"});});
    const row=await read(id);expect(row.errorCode).toBe("HTTP_DNS_FAILED");expect(JSON.stringify(row)).not.toContain("SECRET_RAW_ERROR");
  });
  it.each(["beforeAdmission","afterTransport"])("fences a changed snapshot identity at %s",async(phase)=>{
    const id=await create(),ctx=await context(id);
    const other=(await db.workflowPublished.create({data:{workflowId,publishedBy:userId,version:++version,content:graph}})).id;versions.push(other);
    let pause=phase==="beforeAdmission";
    db.$use(async(params,next)=>{
      const value=await next(params);
      if(pause && params.model==="WorkflowExecution" && params.action==="findFirst" && params.args?.where?.id===id){
        pause=false;await db.workflowExecution.update({where:{id},data:{publishedVersionId:other}});
      }
      return value;
    });
    const transport=vi.fn(async()=>{
      if(phase==="afterTransport")await db.workflowExecution.update({where:{id},data:{publishedVersionId:other}});
      return metadata;
    });
    try{
      expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"stale"});
      expect(transport).toHaveBeenCalledTimes(phase==="beforeAdmission"?0:1);
      expect((await read(id)).checkpointRevision).toBe(phase==="beforeAdmission"?0:1);
    }finally{pause=false;}
  });
  it("keeps workflow HTTP execution disabled",async()=>{
    const id=await create();expect(await processWorkflowExecutionJob(job(id))).toMatchObject({status:"failed"});
    expect((await read(id)).errorCode).toBe("UNSUPPORTED_NODE");
  });
  it("recovers pending state without Redis dispatch even after retry exhaustion",async()=>{
    const id=await create(),ctx=await context(id);
    await runDurableHttpAttempt(ctx,async()=>{
      await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0),processingAttempts:5,dispatchAttempts:8}});
      expect(await recoverExpiredHttpAttempts(id)).toBe(1);return metadata;
    });
    expect((await read(id)).errorCode).toBe("HTTP_OUTCOME_UNKNOWN");
  });
});


describe("guarded HTTP graph processor (injected stubs only)", () => {
  const allowedTargets = ["https://api.example.com/health"];
  const branchGraph = () => ({schemaVersion: 1, nodes: [...graph.nodes,
    node("check", {kind: "condition", field: "ok", operator: "equals", value: "true", nodeOutput: {nodeId: "http", field: "ok"}}),
    node("yes", {kind: "delay", amount: 1, unit: "seconds"}), node("no", {kind: "delay", amount: 2, unit: "seconds"})],
    edges: [...graph.edges, {id: "b", source: "http", target: "check"},
      {id: "c", source: "check", target: "yes", sourceHandle: "true"}, {id: "d", source: "check", target: "no", sourceHandle: "false"}]});

  it.each([200, 503])("runs HTTP -> condition -> Delay -> restart with status %s", async (statusCode) => {
    const content = branchGraph(), id = await create(content);
    await db.workflowExecution.update({where: {id}, data: {input: {ok: statusCode !== 200}}});
    const output = {...metadata, statusCode, ok: statusCode === 200};
    const transport = vi.fn(async () => {
      expect(await read(id)).toMatchObject({checkpoint: {phase: "httpStarted"}, checkpointRevision: 1});
      return output;
    });
    const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    expect(await processor(job(id))).toEqual({executionId: id, status: "waiting"});
    const startedAt = (await read(id)).startedAt;
    expect(await processor(job(id))).toEqual({executionId: id, status: "waiting"});
    const saved = await read(id), branch = statusCode === 200 ? "yes" : "no";
    expect(saved).toMatchObject({checkpointRevision: 3, startedAt, checkpoint: {phase: "afterDelay", steps: ["start", "http", "check", branch],
      decisions: [{nodeId: "check", branch: String(output.ok)}], outputs: [{nodeId: "http", ...output}]}});
    expect(await processor(job(id))).toMatchObject({status: "QUEUED"});
    await db.workflowExecution.update({where: {id}, data: {wakeAt: new Date(0)}});
    const restarted = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    expect(await restarted(job(id))).toMatchObject({status: "completed"});
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await read(id)).startedAt).toEqual(startedAt);
    expect((await db.workflowPublished.findUniqueOrThrow({where: {id: saved.publishedVersionId}})).content).toEqual(content);
  });

  it("deduplicates concurrent jobs across processor instances before durable admission", async () => {
    const id = await create(), transport = vi.fn(async () => metadata);
    const first = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    const second = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    await Promise.all([first(job(id)), second(job(id)), first(job(id))]);
    await second(job(id));
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await read(id)).status).toBe("COMPLETED");
  });

  it("denies an empty operator policy before creating a pending marker", async () => {
    const id = await create(), transport = vi.fn(async () => metadata);
    const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets: []});
    expect(await processor(job(id))).toMatchObject({status: "failed"});
    expect(await read(id)).toMatchObject({checkpoint: null, checkpointRevision: 0, errorCode: "HTTP_TARGET_NOT_ALLOWED"});
    expect(transport).not.toHaveBeenCalled();
  });

  it("ignores user, job and environment gate/policy/transport options in production", async () => {
    vi.stubEnv("HTTP_EXECUTION_ENABLED", "true");
    vi.stubEnv("HTTP_EXECUTION_ALLOWED_TARGETS", JSON.stringify(allowedTargets));
    try {
      const id = await create();
      await db.workflowExecution.update({where: {id}, data: {input: {HTTP_EXECUTION_ENABLED: true}}});
      // The strict queue payload rejects capabilities instead of forwarding them.
      await expect(processWorkflowExecutionJob({data: {executionId: id, http: {enabled: true}}} as Job)).rejects.toThrow();
      expect(await processWorkflowExecutionJob(job(id))).toMatchObject({status: "failed"});
      expect(await read(id)).toMatchObject({checkpointRevision: 0, errorCode: "UNSUPPORTED_NODE"});
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([{credentials: "SECRET"}, {proxy: "SECRET"}, {headers: [{key: "Authorization", value: "SECRET"}]}, {body: "SECRET"},
    {url: "https://api.example.com/health?token=SECRET"}])("rejects raw legacy config before admission %#", async (patch) => {
    const content = structuredClone(graph);
    Object.assign(content.nodes[1]!.data.config, patch);
    const id = await create(content), transport = vi.fn(async () => metadata);
    const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    expect(await processor(job(id))).toMatchObject({status: "failed"});
    const row = await read(id);
    expect(row).toMatchObject({checkpointRevision: 0, checkpoint: null, errorCode: "HTTP_REQUEST_UNSUPPORTED"});
    expect(row.errorMessage).not.toContain("SECRET");
    expect(transport).not.toHaveBeenCalled();
  });

  it("rejects tampered output decisions on restart without resending", async () => {
    const id = await create(branchGraph()), transport = vi.fn(async () => metadata);
    const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    await processor(job(id)); await processor(job(id));
    const row = await read(id);
    const checkpoint = row.checkpoint as Prisma.JsonObject;
    await db.workflowExecution.update({where: {id}, data: {wakeAt: new Date(0), checkpoint: {...checkpoint,
      outputs: [{nodeId: "http", ...metadata, statusCode: 503, ok: false}]} as Prisma.InputJsonObject}});
    expect(await processor(job(id))).toMatchObject({status: "failed"});
    expect((await read(id)).errorCode).toBe("INVALID_CHECKPOINT");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("rejects cross-tenant execution identity before any injected transport", async () => {
    const other = await db.organization.create({data: {name: "Guard tenant"}});
    const id = await create(), transport = vi.fn(async () => metadata);
    try {
      await db.workflowExecution.update({where: {id}, data: {organizationId: other.id}});
      const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
      expect(await processor(job(id))).toMatchObject({status: "failed"});
      expect((await read(id)).errorCode).toBe("EXECUTION_IDENTITY_MISMATCH");
      expect(transport).not.toHaveBeenCalled();
    } finally {
      await db.workflowExecution.delete({where: {id}});
      await db.organization.delete({where: {id: other.id}});
    }
  });

  it("does not re-enter a failed transport even when jobs are redelivered", async () => {
    const id = await create(), transport = vi.fn(async () => {throw Error("SECRET_REMOTE_ERROR");});
    const processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    expect(await processor(job(id))).toMatchObject({status: "failed"});
    await processor(job(id)); await processWorkflowExecutionJob(job(id));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(await read(id)).toMatchObject({errorCode: "HTTP_ATTEMPT_FAILED", errorMessage: "HTTP attempt failed."});
  });

  it.each(["beforeAdmission", "afterAdmission", "afterStubSuccess"])("recovers a graph worker SIGKILL at %s without replay", async (phase) => {
    const id = await create();
    const script = `
      const {db}=await import('@flowforge/db');
      const {createGuardedWorkflowExecutionProcessor}=await import('./src/processors/workflow-execution.ts');
      let returned=false;
      db.$use(async(params,next)=>{
        if((${JSON.stringify(phase)}==='beforeAdmission' && params.model==='WorkflowExecution' && params.action==='findFirst') ||
          (${JSON.stringify(phase)}==='afterStubSuccess' && returned && params.action==='executeRaw'))process.kill(process.pid,'SIGKILL');
        return next(params);
      });
      const processJob=createGuardedWorkflowExecutionProcessor({allowedTargets:${JSON.stringify(allowedTargets)},transport:async()=>{
        if(${JSON.stringify(phase)}==='afterAdmission')process.kill(process.pid,'SIGKILL');
        returned=true; return ${JSON.stringify(metadata)};
      }});
      await processJob({data:{executionId:${JSON.stringify(id)}}});
    `;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
      cwd: fileURLToPath(new URL("../../worker", import.meta.url)), env: {...process.env, TSX_DISABLE_CACHE: "1"}, stdio: "ignore"});
    const timer = setTimeout(() => child.kill("SIGTERM"), 10000);
    const signal = await new Promise<NodeJS.Signals | null>((resolve, reject) => {child.on("error", reject); child.on("exit", (_code, signal) => resolve(signal));});
    clearTimeout(timer); expect(signal).toBe("SIGKILL");
    const abandoned = await read(id);
    expect(abandoned.checkpointRevision).toBe(phase === "beforeAdmission" ? 0 : 1);
    await db.workflowExecution.update({where: {id}, data: {leaseExpiresAt: new Date(0)}});
    const transport = vi.fn(async () => metadata), processor = createGuardedWorkflowExecutionProcessor({transport, allowedTargets});
    await processor(job(id)); await processor(job(id));
    expect(transport).toHaveBeenCalledTimes(phase === "beforeAdmission" ? 1 : 0);
    expect(await read(id)).toMatchObject(phase === "beforeAdmission" ? {status: "COMPLETED"} : {status: "FAILED", errorCode: "HTTP_OUTCOME_UNKNOWN"});
    expect((await read(id)).startedAt).toEqual(abandoned.startedAt);
  });
});

describe("HTTP admission quotas (PostgreSQL, no outbound transport)", () => {
  const policy = (id:string, data:{enabled?:boolean;concurrencyLimit?:number;rateLimit?:number;windowSeconds?:number}) =>
    owner.httpQuotaPolicy.update({where:{id},data});
  const ledger = (executionId:string) => db.httpAdmission.findMany({where:{executionId}});

  it("fails closed for disabled or missing operator policies without a charge",async()=>{
    for (const scope of ["fleet",organizationId]) {
      await policy(scope,{enabled:false});
      const id=await create(), transport=vi.fn(async()=>metadata);
      expect(await runDurableHttpAttempt(await context(id),transport)).toMatchObject({status:"failed"});
      expect((await read(id)).errorCode).toBe("HTTP_QUOTA_DISABLED");
      expect(await ledger(id)).toHaveLength(0); expect(transport).not.toHaveBeenCalled();
      await policy(scope,{enabled:true});
    }
    await owner.httpQuotaPolicy.delete({where:{id:organizationId}});
    const id=await create(),transport=vi.fn(async()=>metadata);
    await runDurableHttpAttempt(await context(id),transport);
    expect((await read(id)).errorCode).toBe("HTTP_QUOTA_DISABLED");expect(transport).not.toHaveBeenCalled();
  });

  it("restricts operator writes and immutable rate charges at the database role boundary",async()=>{
    await expect(db.httpQuotaPolicy.update({where:{id:"fleet"},data:{enabled:false}})).rejects.toThrow();
    const id=await create();await runDurableHttpAttempt(await context(id),async()=>metadata);
    const [charge]=await ledger(id);
    await expect(db.httpAdmission.delete({where:{id:charge!.id}})).rejects.toThrow();
    await expect(db.httpAdmission.update({where:{id:charge!.id},data:{chargedAt:new Date(0)}})).rejects.toThrow();
    await expect(owner.httpQuotaPolicy.update({where:{id:"fleet"},data:{concurrencyLimit:101}})).rejects.toThrow();
    await expect(owner.httpQuotaPolicy.update({where:{id:"fleet"},data:{windowSeconds:0}})).rejects.toThrow();
  });

  it.each(["fleet","tenant"])("bounds concurrent workers under the %s limit",async(scope)=>{
    await policy(scope === "fleet" ? "fleet" : organizationId,{concurrencyLimit:2});
    const executionIds=await Promise.all(Array.from({length:8},()=>create()));
    const contexts=await Promise.all(executionIds.map(context));
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    let denied=0;
    const transport=vi.fn(async()=>{await gate;return metadata;});
    const runs=contexts.map(ctx=>runDurableHttpAttempt(ctx,transport).then(result=>{if(result.status==="failed")denied++;return result;}));
    try {
      await vi.waitFor(()=>{expect(transport).toHaveBeenCalledTimes(2);expect(denied).toBe(6);});
      expect(await db.httpAdmission.count({where:{executionId:{in:executionIds},releasedAt:null}})).toBe(2);
    } finally {release();await Promise.all(runs);}
    expect(await db.httpAdmission.count({where:{executionId:{in:executionIds},releasedAt:null}})).toBe(0);
    expect(await db.httpAdmission.count({where:{executionId:{in:executionIds}}})).toBe(2);
  });

  it.each(["fleet","tenant"])("retains %s rate charges after release and honors the DB window boundary",async(scope)=>{
    await policy(scope === "fleet" ? "fleet" : organizationId,{rateLimit:1,windowSeconds:60});
    const first=await create();await runDurableHttpAttempt(await context(first),async()=>metadata);
    const [charge]=await ledger(first);expect(charge).toMatchObject({releaseReason:"RESULT"});
    const blocked=await create(),transport=vi.fn(async()=>metadata);
    await runDurableHttpAttempt(await context(blocked),transport);
    expect((await read(blocked)).errorCode).toBe("HTTP_QUOTA_EXHAUSTED");expect(transport).not.toHaveBeenCalled();
    // DB-controlled timestamps: no wall-clock mocking or sleep around a window edge.
    await owner.$executeRaw`UPDATE "HttpAdmission" SET "chargedAt"=(statement_timestamp() AT TIME ZONE 'UTC') - INTERVAL '60 seconds' WHERE "id"=${charge!.id}`;
    const next=await create();expect(await runDurableHttpAttempt(await context(next),transport)).toMatchObject({status:"waiting"});
    expect(transport).toHaveBeenCalledTimes(1);expect(await ledger(first)).toHaveLength(1);
  });

  it("releases exactly once after expired-lease recovery, preserving the charge and rejecting stale claims",async()=>{
    const id=await create(),ctx=await context(id);
    await runDurableHttpAttempt(ctx,async()=>{
      await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});return metadata;
    });
    const [pending]=await ledger(id);expect(pending!.releasedAt).toBeNull();
    expect(await recoverExpiredHttpAttempts(id)).toBe(1);
    const [released]=await ledger(id);expect(released!.releaseReason).toBe("RECOVERY");
    expect(await recoverExpiredHttpAttempts(id)).toBe(0);
    expect(await ledger(id)).toEqual([released]);
    const transport=vi.fn(async()=>metadata);await runDurableHttpAttempt(ctx,transport);
    expect(transport).not.toHaveBeenCalled();expect(await ledger(id)).toHaveLength(1);
  });

  it("holds capacity while a live owner is pending, including after the HTTP deadline",async()=>{
    const id=await create(),ctx=await context(id);
    await runDurableHttpAttempt(ctx,async()=>{
      // Lose the revision fence but retain the lease: no unsafe capacity release.
      await db.workflowExecution.update({where:{id},data:{checkpointRevision:{increment:1}}});return metadata;
    });
    expect(await recoverExpiredHttpAttempts(id)).toBe(0);
    expect((await ledger(id))[0]!.releasedAt).toBeNull();
    await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
    await recoverExpiredHttpAttempts(id);expect((await ledger(id))[0]!.releaseReason).toBe("RECOVERY");
  });

  it("rolls back marker and reservation if accounting INSERT is unavailable",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    let enabled=true;
    db.$use(async(params,next)=>{
      if(enabled && params.action==="executeRaw" && JSON.stringify(params.args).includes('INSERT INTO') && JSON.stringify(params.args).includes('HttpAdmission'))
        throw Error("SECRET_ACCOUNTING_UNAVAILABLE");
      return next(params);
    });
    try {
      expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"admission_uncertain"});
      expect(await read(id)).toMatchObject({checkpoint:null,checkpointRevision:0});
      expect(await ledger(id)).toHaveLength(0);expect(transport).not.toHaveBeenCalled();
    } finally {enabled=false;}
  });

  it("does not send or recharge after a real admission commit acknowledgement is lost",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    const original=db.$transaction.bind(db);
    let admission=true;
    vi.spyOn(db,"$transaction").mockImplementationOnce((async(callback: (tx:Prisma.TransactionClient)=>Promise<unknown>)=>{
      const value=await original(callback);
      if(admission){admission=false;throw Error("SECRET_COMMIT_ACK_LOSS");}
      return value;
    }) as unknown as typeof db.$transaction);
    expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"admission_uncertain"});
    expect(await read(id)).toMatchObject({checkpointRevision:1,checkpoint:{phase:"httpStarted"}});
    expect(await ledger(id)).toHaveLength(1);expect(transport).not.toHaveBeenCalled();
    await runDurableHttpAttempt(ctx,transport);expect(transport).not.toHaveBeenCalled();
    await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
    await recoverExpiredHttpAttempts(id);expect((await ledger(id))[0]!.releaseReason).toBe("RECOVERY");
  });

  it("fails closed when the quota store is unavailable",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    let enabled=true;
    db.$use(async(params,next)=>{
      if(enabled && params.action==="queryRaw" && JSON.stringify(params.args).includes('HttpQuotaPolicy'))throw Error("SECRET_QUOTA_STORE_DOWN");
      return next(params);
    });
    try {
      expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"admission_uncertain"});
      expect(await ledger(id)).toHaveLength(0);expect(transport).not.toHaveBeenCalled();
    } finally {enabled=false;}
  });

  it("preserves old records and all baseline migration checksums",async()=>{
    const migrations=await owner.$queryRaw<{migration_name:string;checksum:string}[]>`SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`;
    const {readdir,readFile}=await import("node:fs/promises"),{createHash}=await import("node:crypto");
    const directory=new URL("../../../packages/db/prisma/migrations/",import.meta.url);
    const expected=(await readdir(directory,{withFileTypes:true}))
      .filter((entry)=>entry.isDirectory()).map((entry)=>entry.name).sort();
    expect(migrations.map(({migration_name})=>migration_name).sort()).toEqual(expected);
    for(const migration of migrations){
      const content=await readFile(new URL(`../../../packages/db/prisma/migrations/${migration.migration_name}/migration.sql`,import.meta.url));
      expect(createHash("sha256").update(content).digest("hex")).toBe(migration.checksum);
    }
    // Fresh CI has no sentinel; local upgrade verification creates one before B1.
    const sentinel=await db.organization.findUnique({where:{id:"b1-migration-sentinel"}});
    if(sentinel)expect(sentinel.name).toBe("Existing B1 baseline record");
  });
  it("enforces fleet limits across tenants while keeping tenant rate charges separate",async()=>{
    const org=await db.organization.create({data:{name:"B1 second tenant"}});
    const user=await db.user.create({data:{organizationId:org.id,email:`b1-${crypto.randomUUID()}@integration.flowforge.test`}});
    const workflow=await db.workflow.create({data:{organizationId:org.id,name:"Other tenant"}});
    const published=await db.workflowPublished.create({data:{workflowId:workflow.id,publishedBy:user.id,version:1,content:graph}});
    await owner.httpQuotaPolicy.create({data:{id:org.id,organizationId:org.id,enabled:true,concurrencyLimit:1,rateLimit:1,windowSeconds:60}});
    const others:string[]=[];
    const createOther=async()=>{
      const execution=await db.workflowExecution.create({data:{organizationId:org.id,workflowId:workflow.id,publishedVersionId:published.id,triggeredById:user.id}});
      others.push(execution.id);const claim=await claimWorkflowExecution(execution.id);if(!claim.claimed)throw Error("fixture claim failed");
      return {executionId:execution.id,organizationId:org.id,claimToken:claim.claimToken,checkpointRevision:0};
    };
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>{await gate;return metadata;});
    await policy("fleet",{concurrencyLimit:1});
    const running=runDurableHttpAttempt(ctx,transport);
    try{
      await vi.waitFor(()=>expect(transport).toHaveBeenCalledTimes(1));
      const other=await createOther(),blocked=vi.fn(async()=>metadata);
      expect(await runDurableHttpAttempt(other,blocked)).toMatchObject({status:"failed"});
      expect((await read(other.executionId)).errorCode).toBe("HTTP_QUOTA_EXHAUSTED");expect(blocked).not.toHaveBeenCalled();
      release();await running;
      const next=await createOther();expect(await runDurableHttpAttempt(next,blocked)).toMatchObject({status:"waiting"});
      expect(blocked).toHaveBeenCalledTimes(1);
      const exhausted=await createOther();await runDurableHttpAttempt(exhausted,blocked);expect(blocked).toHaveBeenCalledTimes(1);
      const own=await create();expect(await runDurableHttpAttempt(await context(own),async()=>metadata)).toMatchObject({status:"waiting"});
      // Composite FK rejects a charge whose tenant differs from its execution.
      await expect(owner.httpAdmission.create({data:{id:crypto.randomUUID(),executionId:id,organizationId:org.id,nodeId:"fake",claimToken:crypto.randomUUID(),checkpointRevision:1}})).rejects.toThrow();
    }finally{
      release();await running;
      await owner.httpAdmission.deleteMany({where:{executionId:{in:others}}});
      await db.workflowExecution.deleteMany({where:{id:{in:others}}});await owner.httpQuotaPolicy.delete({where:{id:org.id}});
      await db.workflowPublished.delete({where:{id:published.id}});await db.workflow.delete({where:{id:workflow.id}});
      await db.user.delete({where:{id:user.id}});await db.organization.delete({where:{id:org.id}});
    }
  });

  it("rolls back terminalization if reservation release is unavailable",async()=>{
    const id=await create(),ctx=await context(id),transport=vi.fn(async()=>metadata);
    let enabled=true;
    db.$use(async(params,next)=>{
      if(enabled && params.action==="executeRaw" && JSON.stringify(params.args).includes(JSON.stringify('UPDATE "HttpAdmission" SET').slice(1,-1)))throw Error("SECRET_RELEASE_FAILURE");
      return next(params);
    });
    try{
      expect(await runDurableHttpAttempt(ctx,transport)).toMatchObject({status:"admission_uncertain"});
      expect(await read(id)).toMatchObject({status:"RUNNING",checkpointRevision:1,checkpoint:{phase:"httpStarted"}});
      expect((await ledger(id))[0]!.releasedAt).toBeNull();expect(transport).toHaveBeenCalledTimes(1);
    }finally{enabled=false;}
    await db.workflowExecution.update({where:{id},data:{leaseExpiresAt:new Date(0)}});
    await recoverExpiredHttpAttempts(id);expect((await ledger(id))[0]!.releaseReason).toBe("RECOVERY");
  });

  it("keeps result and release committed after result acknowledgement loss without repeating transport",async()=>{
    const id=await create(),ctx=await context(id);
    const original=db.$transaction.bind(db);
    const transport=vi.fn(async()=>{
      vi.spyOn(db,"$transaction").mockImplementationOnce((async(callback:(tx:Prisma.TransactionClient)=>Promise<unknown>)=>{
        await original(callback);throw Error("SECRET_RESULT_ACK_LOSS");
      }) as unknown as typeof db.$transaction);
      return metadata;
    });
    await runDurableHttpAttempt(ctx,transport);
    expect(await read(id)).toMatchObject({status:"QUEUED",checkpointRevision:2,checkpoint:{phase:"afterHttp"}});
    expect((await ledger(id))[0]!.releaseReason).toBe("RESULT");
    await runDurableHttpAttempt(ctx,transport);expect(transport).toHaveBeenCalledTimes(1);
  });

  it("deduplicates actual BullMQ deliveries across two workers and a restarted processor",async()=>{
    const {Queue:RealQueue,QueueEvents,Worker}=await import("bullmq");
    const {Redis}=await import("ioredis");
    const connection=new Redis(process.env.REDIS_URL!,{maxRetriesPerRequest:null});
    const name=`b1-admission-${crypto.randomUUID()}`;
    const queue=new RealQueue(name,{connection}),events=new QueueEvents(name,{connection});
    const id=await create(),transport=vi.fn(async()=>metadata);
    const capability={transport,allowedTargets:["https://api.example.com/health"]};
    const workers=[new Worker(name,createGuardedWorkflowExecutionProcessor(capability),{connection}),
      new Worker(name,createGuardedWorkflowExecutionProcessor(capability),{connection})];
    try{
      await events.waitUntilReady();await Promise.all(workers.map(worker=>worker.waitUntilReady()));
      const deliveries=await Promise.all(Array.from({length:6},()=>queue.add("execution",{executionId:id},{attempts:3})));
      await Promise.all(deliveries.map(delivery=>delivery.waitUntilFinished(events,10000)));
      await createGuardedWorkflowExecutionProcessor(capability)(job(id));
      expect(transport).toHaveBeenCalledTimes(1);
      expect(await ledger(id)).toHaveLength(1);expect((await ledger(id))[0]!.releaseReason).toBe("RESULT");
      for(const delivery of deliveries)await delivery.remove();
    }finally{
      await Promise.all(workers.map(worker=>worker.close()));await events.close();await queue.close();await connection.quit();
    }
  });

});
