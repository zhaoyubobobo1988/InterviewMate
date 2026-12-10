// Run against the app.asar from an installed (or candidate unpacked) Windows release.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const archive = path.resolve(process.argv[2]);
const output = process.argv[3];
const digest = value => createHash('sha256').update(value).digest('hex');
const read = name => asar.extractFile(archive, name);
async function verify() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'interviewmate-protocol-'));
  const files = ['server-answers.cjs', 'core.cjs', 'answer-skills.cjs'];
  try {
    for (const file of files) fs.writeFileSync(path.join(temporary, file), read(path.join('src', file)));
    const {ServerAnswers} = require(path.join(temporary, 'server-answers.cjs'));
    const requests=[];
    const client=new ServerAnswers(async (url, options)=>{
      const payload=JSON.parse(options.body);
      const route=new URL(url).pathname;
      assert.equal(route,'/v1/answers/stream');
      assert.equal(options.headers['X-InterviewMate-Knowledge-Status'], '1');
      requests.push({route, ...payload});
      return new Response('data: '+JSON.stringify({type:'done',question_id:payload.question_id})+'\n\n',
        {headers:{'content-type':'text/event-stream'}});
    });
    const provider={baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',interviewId:'synthetic-interview'};
    await Promise.all([false,true].map(async (on,i)=>{
      const id='q'+i, settings={styleName:'style-'+i,systemPrompt:'rule-'+i};
      await client.answer(provider,settings,'synthetic '+i, e=>assert.equal(e.question_id,id),
        new AbortController().signal,{question_id:id,request_id:'r'+i},on ? 'test-generation' : null);
    }));
    assert.equal(requests.length,2);
    for (const [i,body] of requests.entries()){
      assert.equal(body.settings.systemPrompt,'rule-'+i);
      assert.equal(body.settings.styleName,'style-'+i);
      assert.equal(body.knowledge_mode,i?'server':undefined);
      assert.equal(body.knowledge_version,i?'test-generation':undefined);
      assert.ok(!Object.hasOwn(body,'contextId'));
    }
    const paths=[...files,'main.cjs','interview-records.cjs','interview-record-db.cjs'];
    const source_matches=Object.fromEntries(paths.map(file=>{
      const packed=read(path.join('src',file));
      assert.equal(digest(packed),digest(fs.readFileSync(path.join(__dirname,'..','src',file))),file);
      return [file,digest(packed)];
    }));
    const result={version:JSON.parse(read('package.json')).version,asar_sha256:digest(fs.readFileSync(archive)),
      source_files_sha256:source_matches,requests,transport:'in-process protocol test on extracted candidate JavaScript, no external API'};
    if(output) fs.writeFileSync(output,JSON.stringify(result,null,2));
    console.log(result.version,result.asar_sha256,'2 campus requests passed');
  } finally {
    for (const f of files) {const p=path.join(temporary,f);if(fs.existsSync(p))fs.unlinkSync(p);}
    fs.rmdirSync(temporary);
  }
}
verify().catch(e=>{ console.error(e);process.exitCode=1;});
