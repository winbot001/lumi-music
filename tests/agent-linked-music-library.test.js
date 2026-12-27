'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createLinkedMusicLibrary,baseAddress,parseListing}=require('../lib/agent-linked-music-library');
const TOKEN='a'.repeat(32);
function row(href,dir=false){return '<d:response><d:href>'+href+'</d:href><d:propstat><d:prop><d:resourcetype>'+(dir?'<d:collection/>':'')+'</d:resourcetype><d:getcontentlength>1024</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';}
function xml(rows){return '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">'+rows.join('')+'</d:multistatus>';}
test('only explicit HTTPS folder; credentials and cross-origin/out-of-root listings are rejected',()=>{
assert.equal(baseAddress('http://example.invalid/music'),null);
assert.equal(baseAddress('https://u:p@example.invalid/music/'),null);
assert.equal(baseAddress('https://example.invalid/music?token=secret'),null);
const base=baseAddress('https://example.invalid/music/');
const result=parseListing(xml([row('/music/',true),row('/music/Artist%20-%20Test.wav'),row('https://evil.invalid/music/Bad.mp3'),row('/music/../secret.mp3'),row('/outside/private.mp3'),row('/music/%2fescape.mp3'),row('/music/nested/file.mp3'),row('/music/unknown.html')]),base,base);
assert.equal(result.length,1);assert.equal(result[0].name,'Artist - Test.wav');
assert.throws(()=>parseListing('<!DOCTYPE root [<!ENTITY x SYSTEM "file:///bad">]>'+xml([]),base,base),/invalid-listing/);
});
test('connected library only reads selection by session token with range, revocation and no public audio request',async t=>{
 const calls=[],silent=Buffer.alloc(1024);
 const server=http.createServer((req,res)=>{
   calls.push({method:req.method,path:req.url,range:req.headers.range||'',authorization:req.headers.authorization});
   if(req.method==='PROPFIND'&&req.url==='/library/'){res.writeHead(207,{'Content-Type':'application/xml'});res.end(xml([row('/library/',true),row('/library/Artist%20-%20Test.wav'),row('https://external.invalid/library/not-allowed.wav')]));return;}
   if(req.url==='/library/Artist%20-%20Test.wav'&&req.method==='GET'){res.writeHead(req.headers.range?206:200,{'Content-Type':'audio/wav','Content-Length':req.headers.range?8:1024,...(req.headers.range?{'Content-Range':'bytes 0-7/1024','Accept-Ranges':'bytes'}:{})});res.end(req.headers.range?silent.subarray(0,8):silent);return;}
   res.writeHead(404);res.end();
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const addr='http://127.0.0.1:'+server.address().port+'/library/';
 const l=createLinkedMusicLibrary({allowLoopbackTest:true,makeId:()=>TOKEN});
 assert.equal((await l.connect({url:addr})).reason,'authorization-required');assert.equal(calls.length,0);
 assert.equal((await l.connect({url:addr,authorized:true,username:'fixture',password:'example'})).count,1);
 const found=l.search({query:'Test',artist:'',title:''});assert.equal(found.total,1);assert.equal(found.exactId,'linked-'+TOKEN);assert.equal(calls.length,1);
 assert.equal(found.items[0].stream,'lumi://linked/'+TOKEN);assert.ok(!JSON.stringify(found).includes('fixture')&&!JSON.stringify(found).includes(addr));assert.equal(l.findLink(addr+'Artist%20-%20Test.wav').id,'linked-'+TOKEN);assert.equal(l.findLink('https://unknown.invalid/track.wav'),null);assert.equal(l.findLink(addr+'unindexed.wav'),null);assert.equal(calls.length,1);
 const invalid=await l.serve(new Request('lumi://linked/'+'b'.repeat(32)));assert.equal(invalid.status,404);assert.equal(calls.length,1);
 const r=await l.serve(new Request(found.items[0].stream,{headers:{range:'bytes=0-7'}}));assert.equal(r.status,206);assert.equal(r.headers.get('Content-Range'),'bytes 0-7/1024');assert.equal((await r.arrayBuffer()).byteLength,8);assert.equal(calls.length,2);
 assert.equal(calls[1].authorization,'Basic '+Buffer.from('fixture:example').toString('base64'));assert.equal(calls[1].range,'bytes=0-7');
 l.disconnect();assert.equal(l.search({query:'Test'}).ok,false);assert.equal((await l.serve(new Request(found.items[0].stream))).status,404);assert.equal(calls.length,2);
});
test('network content cannot substitute a redirect or non-audio page',async()=>{
 const logs=[];
 const l=createLinkedMusicLibrary({makeId:()=>TOKEN,fetchImpl:async (u,opts)=>{logs.push([u,opts.redirect]);if(opts.method==='PROPFIND')return new Response(xml([row('/music/Test.wav')]),{status:207});return new Response('not audio',{status:200,headers:{'Content-Type':'text/html'}});}});
 assert.equal((await l.connect({url:'https://example.invalid/music/',authorized:true})).count,1);
 assert.equal((await l.serve(new Request('lumi://linked/'+TOKEN))).status,415);
 assert.deepEqual(logs,[['https://example.invalid/music/','error'],['https://example.invalid/music/Test.wav','error']]);
});