#!/usr/bin/env node
// Sandbox-friendly end-to-end demonstration of the offline reading package.
//
// The exporter's HTTP/Range path is implemented in the plugin and exercised by
// scripts/offline-reading-origin-server.mjs in a normal network-enabled shell.
// This runner uses file:// canonical resources and the same resumable chunk
// reader so the required interrupt/resume workflow can run where loopback
// socket binding is disabled by the execution sandbox.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {createRequire} from "node:module";
import {fileURLToPath,pathToFileURL} from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const workRoot = process.env.ORP_WORK_DIR || path.join(repoRoot,"artifacts","offline-reading-demo");
const mediaRoot = path.join(workRoot,"source-media");
const sourceWiki = path.join(workRoot,"source-wiki");
const sourceTiddlers = path.join(sourceWiki,"tiddlers");
const packageDir = path.join(workRoot,"package");
const reimportWiki = path.join(workRoot,"reimport-wiki");
const reimportedWiki = path.join(workRoot,"reimported-wiki");
const resultsPath = path.join(workRoot,"demo-results.json");

const ROOT_TITLE = "离线阅读演示：出口检查清单";
const IMAGE_TITLE = "离线演示图片";
const DOC_TITLE = "离线演示文档";
const PUBLIC_TITLE = "公开附件说明";
const PRIVATE_TITLE = "私密笔记：不要随包带走";
const DRAFT_TITLE = "未选草稿：另一份资料";
const CREDENTIAL_TITLE = "$:/config/OfflineDemo/RemoteCredentials";
const MISSING_TITLE = "已移除的旧稿";
const PRIVATE_SECRET = "orp-private-secret-7f3c9a1e2b";
const DRAFT_SECRET = "orp-draft-secret-4d81a0c2f6";
const REMOTE_TOKEN = "orp-remote-credential-9a61c4e8b2";
const REMOTE_BEARER = "orp_remote_bearer_31d77b90e5a2";
const ROOT_MARKER = "验收标记-蓝河-20261208-自包含包";

const results = {startedAt:new Date().toISOString(),workRoot,assertions:[],steps:{}};
function assert(condition,name,details) {
	results.assertions.push({name,ok:Boolean(condition),details:details || ""});
	if(!condition) throw new Error(`Assertion failed: ${name}${details ? " — " + details : ""}`);
	console.log(`[assert] PASS ${name}`);
}
function step(name,details) { results.steps[name]={at:new Date().toISOString(),...details}; console.log(`[step] ${name}`); }
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const mkdirp = target => fs.mkdirSync(target,{recursive:true});
function writeText(file,text) { mkdirp(path.dirname(file)); fs.writeFileSync(file,text,"utf8"); }
function sha256File(file) { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }
function writeTiddler(file,fields,body="") {
	const header = Object.entries(fields).filter(([,value])=>value !== undefined && value !== null)
		.map(([key,value])=>`${key}: ${Array.isArray(value) ? value.join(" ") : value}`).join("\n");
	writeText(file,header + (body ? "\n\n" + body.trim() + "\n" : "\n"));
}
function runNodeLogged(args,logFile,options={}) {
	return new Promise((resolve,reject)=>{
		const logFd = fs.openSync(logFile,"w");
		const child = spawn(process.execPath,args,{
			cwd:repoRoot,
			stdio:["ignore",logFd,logFd],
			env:{...process.env,...(options.env || {})}
		});
		const timer = options.timeout ? setTimeout(()=>{child.kill("SIGKILL");},options.timeout) : null;
		child.on("error",error=>{try{fs.closeSync(logFd);}catch(e){}reject(error);});
		child.on("close",(code,signal)=>{
			if(timer) clearTimeout(timer);
			try { fs.closeSync(logFd); } catch(e) {}
			resolve({code,signal,logFile});
		});
	});
}
async function waitForPartial(dir,minBytes=8192,timeoutMs=20000) {
	const deadline=Date.now()+timeoutMs;
	while(Date.now()<deadline) {
		let files=[];
		try { files=fs.readdirSync(dir).filter(name=>name.endsWith(".part")).map(name=>path.join(dir,name)); } catch(e) {}
		for(const file of files) {
			const size=fs.statSync(file).size;
			if(size>=minBytes) return {file,size};
		}
		await sleep(100);
	}
	return null;
}

async function main() {
	fs.rmSync(workRoot,{recursive:true,force:true});
	mkdirp(mediaRoot); mkdirp(sourceTiddlers); mkdirp(packageDir);

	const imageSource = path.join(repoRoot,"editions","tour","tiddlers","Solar System","Venus Image.png");
	const docSource = path.join(repoRoot,"editions","tw5.com","tiddlers","images","Motovun Jack.pdf");
	assert(fs.existsSync(imageSource),"fixture image exists",imageSource);
	assert(fs.existsSync(docSource),"fixture document exists",docSource);
	const imageFile = path.join(mediaRoot,"demo-image.png");
	const docFile = path.join(mediaRoot,"demo-document.pdf");
	fs.copyFileSync(imageSource,imageFile);
	fs.copyFileSync(docSource,docFile);
	const imageUrl = pathToFileURL(imageFile).href;
	const docUrl = pathToFileURL(docFile).href;
	const imageSourceHash = sha256File(imageFile);
	const docSourceHash = sha256File(docFile);

	writeText(path.join(sourceWiki,"tiddlywiki.info"),JSON.stringify({
		description:"Offline reading package file-transport fixture",
		plugins:["tiddlywiki/offline-reading-package"]
	},null,2)+"\n");

	writeTiddler(path.join(sourceTiddlers,"01-root.tid"),{
		title:ROOT_TITLE,type:"text/vnd.tiddlywiki",tags:"离线包演示",
		created:"20261208013000000",modified:"20261208013000000"
	},`! 离线阅读包验收资料

${ROOT_MARKER}

这篇选中资料同时引用一张使用 \`_canonical_uri\` 的规范外链图片，以及一份 PDF 文档附件。

[img[离线图片说明|${IMAGE_TITLE}]]

附件文档：[[打开 PDF 附件|${DOC_TITLE}]]。

补充说明见 [[${PUBLIC_TITLE}]]；历史引用 [[${MISSING_TITLE}]] 已不在当前库中。
`);
	writeTiddler(path.join(sourceTiddlers,"02-image.tid"),{title:IMAGE_TITLE,type:"image/png",_canonical_uri:imageUrl});
	writeTiddler(path.join(sourceTiddlers,"03-document.tid"),{title:DOC_TITLE,type:"application/pdf",_canonical_uri:docUrl});
	writeTiddler(path.join(sourceTiddlers,"04-public-note.tid"),{
		title:PUBLIC_TITLE,type:"text/vnd.tiddlywiki",tags:"离线包公开依赖"
	},`! 公开附件说明

图片是 480×480 的 PNG，文档是一页 PDF；两者都由根资料实际引用。

这条公开说明还引用了一条应被边界策略拦截的内部备注：[[${PRIVATE_TITLE}]]。
`);
	writeTiddler(path.join(sourceTiddlers,"90-private-note.tid"),{
		title:PRIVATE_TITLE,type:"text/vnd.tiddlywiki",tags:"private",private:"yes"
	},`! 私密笔记\n\n这是不应被导出的私密内容。${PRIVATE_SECRET}\n`);
	writeTiddler(path.join(sourceTiddlers,"91-unselected-draft.tid"),{
		title:DRAFT_TITLE,type:"text/vnd.tiddlywiki",tags:"draft",["draft.of"]:"未选择的正式资料"
	},`! 未选草稿\n\n这是未选中的草稿，包含 ${DRAFT_SECRET}。\n\n[[${PRIVATE_TITLE}]]\n\n[[${CREDENTIAL_TITLE}]]\n`);
	writeTiddler(path.join(sourceTiddlers,"92-remote-credentials.tid"),{
		title:CREDENTIAL_TITLE,type:"application/json",token:REMOTE_TOKEN,authorization:`Bearer ${REMOTE_BEARER}`,
		server:"http://credential-server.example.test"
	},JSON.stringify({token:REMOTE_TOKEN,authorization:`Bearer ${REMOTE_BEARER}`},null,2));
	step("fixture-created",{imageUrl,docUrl,imageSourceHash,docSourceHash});

	const twCli = path.join(repoRoot,"tiddlywiki.js");
	const exportArgs = [twCli,sourceWiki,"--export-reading-package",`title=${ROOT_TITLE}`,`out=${packageDir}`,"resume=yes","slowChunkBytes=2048","slowChunkMs=80"];
	let firstExited=false; let firstExit=null;
	const firstLog = path.join(workRoot,"export-first.log");
	const firstLogFd = fs.openSync(firstLog,"w");
	const first = spawn(process.execPath,exportArgs,{
		cwd:repoRoot,
		stdio:["ignore",firstLogFd,firstLogFd],
		env:{...process.env,ORP_SLOW_CHUNK_BYTES:"2048",ORP_SLOW_CHUNK_MS:"80"}
	});
	first.on("exit",(code,signal)=>{firstExited=true;firstExit={code,signal};});
	const partial = await waitForPartial(path.join(packageDir,"files"),2048,25000);
	if(firstExited) {
		const firstLogText = fs.existsSync(firstLog) ? fs.readFileSync(firstLog,"utf8") : "";
		throw new Error("First export exited early: "+JSON.stringify(firstExit)+"\n"+firstLogText);
	}
	assert(Boolean(partial),"slow resource partial observed",partial && partial.file);
	const sizeAtKill = fs.statSync(partial.file).size;
	first.kill("SIGKILL");
	await new Promise(resolve=>first.once("exit",resolve));
	try { fs.closeSync(firstLogFd); } catch(e) {}
	results.steps.interruption={partialFile:path.relative(workRoot,partial.file),sizeAtKill,exit:firstExit};
	step("resource-read-interrupted",results.steps.interruption);
	assert(firstExit.signal==="SIGKILL","exporter killed during resource read");
	assert(sizeAtKill>0,"partial bytes retained",`${sizeAtKill}`);

	const resumeLog = path.join(workRoot,"export-resume.log");
	const resume = await runNodeLogged([twCli,sourceWiki,"--export-reading-package",`title=${ROOT_TITLE}`,`out=${packageDir}`,"resume=yes"],resumeLog,{timeout:180000});
	const resumeText = fs.readFileSync(resumeLog,"utf8");
	assert(resume.code===0,"resumed export succeeds",resumeText.slice(-3000));
	assert(resumeText.includes("Resuming file resource"),"resume log records byte offset continuation",resumeText.slice(-1000));
	step("export-resumed",{code:resume.code,logTail:resumeText.slice(-1500)});

	for(const name of ["index.html","reimport.html","tiddlers.json","manifest.json","README.md"]) {
		assert(fs.existsSync(path.join(packageDir,name)),"package file "+name);
	}
	const manifest = JSON.parse(fs.readFileSync(path.join(packageDir,"manifest.json"),"utf8"));
	const core = require(path.join(repoRoot,"plugins","tiddlywiki","offline-reading-package","lib","reading-package-core.js"));
	const report = core.verifyPackageData(manifest);
	assert(report.ok,"package graph/link verification passes",report.issues.map(i=>i.check+": "+i.details).join("; "));
	results.packageReport=report;
	for(const asset of manifest.assets) {
		const file=path.join(packageDir,asset.path);
		assert(fs.existsSync(file),"asset exists "+asset.path);
		assert(sha256File(file)===asset.sha256 && fs.statSync(file).size===asset.bytes,"asset hash/size "+asset.path);
	}
	const imageAsset=manifest.assets.find(a=>a.path.endsWith(".png") && a.sourceKind==="file");
	const pdfAsset=manifest.assets.find(a=>a.path.endsWith(".pdf") && a.sourceKind==="file");
	assert(imageAsset && imageAsset.sha256===imageSourceHash,"resumed PNG is byte-identical to source");
	assert(pdfAsset && pdfAsset.sha256===docSourceHash,"PDF asset hash matches source");
	assert(!fs.readdirSync(path.join(packageDir,"files")).some(n=>n.endsWith(".part")),"no part files remain");
	assert(!fs.existsSync(path.join(packageDir,".offline-package-state.json")),"state file cleaned");

	const forbidden=[PRIVATE_SECRET,DRAFT_SECRET,REMOTE_TOKEN,REMOTE_BEARER,PRIVATE_TITLE,DRAFT_TITLE,CREDENTIAL_TITLE,workRoot,"file://"];
	const textExt=new Set([".html",".json",".md",".js",".tid",".svg",".txt",".css"]);
	const leaks=[];
	(function scan(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())scan(full);else if(textExt.has(path.extname(entry.name).toLowerCase())){const text=fs.readFileSync(full,"utf8");for(const needle of forbidden){if(text.includes(needle))leaks.push({file:path.relative(packageDir,full),needle});}}}})(packageDir);
	assert(leaks.length===0,"package has no secrets, excluded titles, source paths or file:// URLs",JSON.stringify(leaks,null,2));
	assert(manifest.tiddlers.some(t=>t.title===ROOT_TITLE),"root included");
	assert(manifest.tiddlers.some(t=>t.title===IMAGE_TITLE),"image tiddler included");
	assert(manifest.tiddlers.some(t=>t.title===DOC_TITLE),"document tiddler included");
	assert(manifest.tiddlers.some(t=>t.title===PUBLIC_TITLE),"transitive public note included");
	assert(!manifest.tiddlers.some(t=>[PRIVATE_TITLE,DRAFT_TITLE,CREDENTIAL_TITLE].includes(t.title)),"trap tiddlers excluded");
	assert(manifest.omitted.blockedCount>=1,"private reference blocked at graph boundary");
	step("package-audited",{tiddlerCount:manifest.tiddlers.length,assetCount:manifest.assets.length,omitted:manifest.omitted});

	let jsdomResult={ran:false};
	try {
		const jsdomPath=process.env.JSDOM_MODULE_PATH || "jsdom";
		const {JSDOM,VirtualConsole}=require(jsdomPath);
		const virtualConsole=new VirtualConsole(); const consoleErrors=[];
		virtualConsole.on("jsdomError",error=>consoleErrors.push(error.message || String(error)));
		const dom=await JSDOM.fromFile(path.join(packageDir,"index.html"),{runScripts:"dangerously",resources:"usable",pretendToBeVisual:true,virtualConsole});
		const window=dom.window; const doc=window.document;
		const deadline=Date.now()+15000;
		while(Date.now()<deadline && !window.__ORP_READER__) await sleep(100);
		assert(Boolean(window.__ORP_READER__),"reader app boots in DOM");
		await sleep(500);
		assert(window.__ORP_READER__.report.ok,"reader's reimport audit passes",JSON.stringify(window.__ORP_READER__.report.issues));
		const rootSection=doc.querySelector(`[data-tiddler-section][data-title="${ROOT_TITLE}"]`);
		assert(rootSection && !rootSection.hidden,"root page visible");
		assert(rootSection.textContent.includes(ROOT_MARKER),"root body text present");
		const rootImage=rootSection.querySelector("img");
		assert(rootImage && /^files\/r[0-9a-f]+\.png$/.test(rootImage.getAttribute("src")),"image uses packaged relative path",rootImage && rootImage.getAttribute("src"));
		const docLink=Array.from(rootSection.querySelectorAll("a")).find(a=>{try{return decodeURIComponent((a.getAttribute("href")||"").slice(1))===DOC_TITLE;}catch(e){return false;}});
		assert(Boolean(docLink),"document reference link present");
		docLink.click(); await sleep(300);
		const docSection=doc.querySelector(`[data-tiddler-section][data-title="${DOC_TITLE}"]`);
		assert(docSection && !docSection.hidden,"document resource page opens via reference");
		const pdfFrame=docSection.querySelector("iframe");
		assert(pdfFrame && /^files\/r[0-9a-f]+\.pdf$/.test(pdfFrame.getAttribute("src")),"PDF iframe points to included file",pdfFrame && pdfFrame.getAttribute("src"));
		doc.querySelector("#reimport-open").click(); await sleep(250);
		assert(!doc.querySelector("#reimport-dialog").hidden,"reimport entry opens");
		const reportText=doc.querySelector("#reimport-report").textContent;
		assert(reportText.includes("PASS") && reportText.includes("links-point-to-included-objects"),"reimport panel verifies links");
		doc.querySelector("#run-reimport-check").click(); await sleep(200);
		jsdomResult={ran:true,summary:window.__ORP_READER__.report.summary,resourceEvents:window.__ORP_READER__.resourceEvents,consoleErrors:consoleErrors.slice(0,30)};
		dom.window.close();
	} catch(error) {
		jsdomResult={ran:false,error:error.stack || String(error)};
		results.assertions.push({name:"jsdom-reader",ok:false,details:error.message});
		console.warn("JSDOM verification failed:",error);
	}
	results.jsdom=jsdomResult;
	step("reader-dom-verified",jsdomResult);
	assert(jsdomResult.ran,"offline reader interaction executed");

	mkdirp(reimportWiki);
	writeText(path.join(reimportWiki,"tiddlywiki.info"),JSON.stringify({description:"Fresh reimport wiki",plugins:[],themes:["tiddlywiki/vanilla","tiddlywiki/snowwhite"]},null,2)+"\n");
	const importLog=path.join(workRoot,"reimport-export.log");
	const importResult=await runNodeLogged([twCli,reimportWiki,"--load",path.join(packageDir,"tiddlers.json"),"--savewikifolder",reimportedWiki],importLog,{timeout:180000});
	const importLogText=fs.readFileSync(importLog,"utf8");
	assert(importResult.code===0,"TiddlyWiki imports tiddlers.json and saves fresh wiki folder",importLogText.slice(-3000));
	assert(fs.existsSync(path.join(reimportedWiki,"tiddlywiki.info")),"reimported wiki info created");
	const savedTids=fs.readdirSync(path.join(reimportedWiki,"tiddlers")).filter(n=>n.endsWith(".tid"));
	assert(savedTids.length>=6,"reimported folder has package tiddlers",String(savedTids.length));
	fs.cpSync(path.join(packageDir,"files"),path.join(reimportedWiki,"files"),{recursive:true});

	const rootRenderLog=path.join(workRoot,"root-render.log");
	const rootRender=await runNodeLogged([twCli,reimportedWiki,"--rendertiddler",ROOT_TITLE,"root-render.html","text/html"],rootRenderLog,{timeout:120000});
	assert(rootRender.code===0,"render imported root with TiddlyWiki",fs.readFileSync(rootRenderLog,"utf8").slice(-2000));
	const rootRenderFile=path.join(reimportedWiki,"output","root-render.html");
	assert(fs.existsSync(rootRenderFile),"root render file written");
	const rootHtml=fs.readFileSync(rootRenderFile,"utf8");
	assert(rootHtml.includes(imageAsset.path),"reimported root rendering references local image",imageAsset.path);
	assert(rootHtml.includes(pdfAsset.path) || rootHtml.includes(DOC_TITLE) || rootHtml.includes(encodeURIComponent(DOC_TITLE)),"reimported root rendering references document link");
	const docRenderLog=path.join(workRoot,"doc-render.log");
	const docRender=await runNodeLogged([twCli,reimportedWiki,"--rendertiddler",DOC_TITLE,"doc-render.html","text/html"],docRenderLog,{timeout:120000});
	assert(docRender.code===0,"render imported document tiddler",fs.readFileSync(docRenderLog,"utf8").slice(-2000));
	const docHtml=fs.readFileSync(path.join(reimportedWiki,"output","doc-render.html"),"utf8");
	assert(docHtml.includes(pdfAsset.path),"reimported document renders local PDF path",pdfAsset.path);
	assert(!rootHtml.includes("file://") && !rootHtml.includes(workRoot),"rendered reimport output has no source machine path");
	step("tiddlywiki-reimport-verified",{savedTidCount:savedTids.length,rootRender:rootRenderFile,docRender:path.join(reimportedWiki,"output","doc-render.html")});

	const tar=spawnSync("tar",["-czf",path.join(workRoot,"reading-package.tar.gz"),"-C",packageDir,"."],{encoding:"utf8"});
	assert(tar.status===0,"tar.gz package created",tar.stderr);

	results.finishedAt=new Date().toISOString();
	results.ok=results.assertions.every(a=>a.ok);
	writeText(resultsPath,JSON.stringify(results,null,2)+"\n");
	const md=[
		"# 自包含阅读包实际验证报告",
		"",
		`- 时间：${results.startedAt} → ${results.finishedAt}`,
		`- 结果：${results.ok ? "全部通过" : "存在失败"}`,
		`- 断言：${results.assertions.filter(a=>a.ok).length}/${results.assertions.length}`,
		`- 包目录：\`${packageDir}\``,
		`- 归档：\`${path.join(workRoot,"reading-package.tar.gz")}\``,
		`- 中断：${JSON.stringify(results.steps.interruption,null,2)}`,
		`- 包内核对：${report.summary.passedCount}/${report.summary.checkCount}`,
		`- JSDOM 阅读页：${jsdomResult.ran ? "已执行点击/重新导入面板核对" : "未执行"}`,
		`- TiddlyWiki 重新导入：${results.steps["tiddlywiki-reimport-verified"] ? "已通过" : "未完成"}`,
		"",
		"## 断言明细",
		...results.assertions.map(a=>`- [${a.ok ? "x" : " "}] ${a.name}${a.details ? " — "+String(a.details).slice(0,500) : ""}`),
		""
	].join("\n");
	writeText(path.join(workRoot,"VERIFICATION.md"),md);
	console.log("\nDEMO VERIFICATION COMPLETE",resultsPath);
	if(!results.ok) process.exitCode=1;
}

main().catch(error=>{
	console.error(error);
	results.fatal={message:error.message,stack:error.stack,at:new Date().toISOString()};
	results.finishedAt=new Date().toISOString(); results.ok=false;
	try{writeText(resultsPath,JSON.stringify(results,null,2)+"\n");}catch(e){}
	process.exit(1);
});
