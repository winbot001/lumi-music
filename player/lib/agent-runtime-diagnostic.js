'use strict';
function safeVersion(value){return typeof value==='string'&&/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(value)?value:'unknown';}
function runtimeDiagnostic({electron,node,platform,arch,profileIsolated,packaged}={}){
 const runtime=safeVersion(electron);
 return {runtime,node:safeVersion(node),platform:['win32','darwin','linux'].includes(platform)?platform:'unknown',arch:['x64','arm64','ia32'].includes(arch)?arch:'unknown',packaged:packaged===true,profileIsolated:profileIsolated===true,
  flavor:runtime==='45.8.2'?'electron45-eval':runtime==='37.10.3'?'electron37-local-lab':'unverified-runtime',
  status:profileIsolated===true?'preflight-ok':'profile-isolation-failed'};
}
module.exports={runtimeDiagnostic};