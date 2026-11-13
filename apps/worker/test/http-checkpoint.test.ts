import { describe, expect, it } from "vitest";
import { planWorkflowHttpAttempt, runWorkflowSnapshot } from "../src/processors/workflow-graph-runner.js";

const node = <T extends {kind:string}>(id: string, config: T) => ({id,type:config.kind,position:{x:0,y:0},data:{kind:config.kind,label:id,description:"",config}});
const http = node("http",{kind:"httpRequest",method:"GET",url:"https://api.example.com/health",headers:[],body:""});
const graph = {schemaVersion:1,nodes:[node("start",{kind:"manualTrigger",label:"Start",description:""}),http,node("wait",{kind:"delay",amount:1,unit:"seconds"})],edges:[{id:"a",source:"start",target:"http"},{id:"b",source:"http",target:"wait"}]};
const output = {nodeId:"http",statusCode:200,ok:true,durationMs:1,bytesReceived:0};
const checkpoint = {version:2,phase:"afterHttp",steps:["start","http"],decisions:[],nextNodeId:"wait",outputs:[output]};
describe("versioned HTTP progress",()=>{
  it("plans an HTTP intent without executing or completing its step",()=>{
    expect(planWorkflowHttpAttempt(graph,{})).toMatchObject({steps:["start"],http:{nodeId:"http",nextNodeId:"wait"}});
    expect(()=>runWorkflowSnapshot(graph,{})).toThrow(expect.objectContaining({code:"UNSUPPORTED_NODE"}));
  });
  it("resumes after HTTP and carries only bounded metadata across a Delay",()=>{
    expect(runWorkflowSnapshot(graph,{},checkpoint)).toMatchObject({steps:["start","http","wait"],outputs:[output],delay:{milliseconds:1000,nextNodeId:null}});
  });
  it.each([{...output,ok:false},{...output,bytesReceived:65537},{...output,headers:"SECRET"}])("rejects corrupt metadata %#",(bad)=>{
    expect(()=>runWorkflowSnapshot(graph,{}, {...checkpoint,outputs:[bad]})).toThrow(expect.objectContaining({code:"INVALID_CHECKPOINT"}));
  });
  it("rejects raw unsupported options before the draft parser can strip them",()=>{
    const bad=structuredClone(graph); Object.assign(bad.nodes[1]!.data.config,{proxy:"SECRET"});
    expect(()=>planWorkflowHttpAttempt(bad,{})).toThrow(expect.objectContaining({code:"HTTP_REQUEST_UNSUPPORTED"}));
  });
  it("rejects a completed HTTP step whose original configuration was unsupported",()=>{
    const bad=structuredClone(graph);Object.assign(bad.nodes[1]!.data.config,{proxy:"SECRET"});
    expect(()=>runWorkflowSnapshot(bad,{},checkpoint)).toThrow(expect.objectContaining({code:"INVALID_CHECKPOINT"}));
  });
  it("rejects a corrupt persisted condition decision against immutable input",()=>{
    const condition=node("branch",{kind:"condition",field:"go",operator:"equals",value:"yes"});
    const bad={schemaVersion:1,nodes:[graph.nodes[0],condition,http,graph.nodes[2]],edges:[{id:"a",source:"start",target:"branch"},{id:"b",source:"branch",target:"http",sourceHandle:"false"},{id:"c",source:"http",target:"wait"}]};
    expect(()=>runWorkflowSnapshot(bad,{go:"yes"},{...checkpoint,steps:["start","branch","http"],decisions:[{nodeId:"branch",branch:"false"}]}))
      .toThrow(expect.objectContaining({code:"INVALID_CHECKPOINT"}));
  });
});
