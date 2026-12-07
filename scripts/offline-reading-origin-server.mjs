#!/usr/bin/env node
// Minimal original-media server for the offline reading package verification.
// It supports Range requests and deliberately streams slowly so the exporter
// can be interrupted mid-read and resumed.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
	const args = {root:process.cwd(),port:0,slowMs:90,chunkBytes:2048};
	for(let i=2;i<argv.length;i++) {
		const arg = argv[i];
		if(arg === "--root") { args.root = path.resolve(argv[++i]); }
		else if(arg === "--port") { args.port = Number(argv[++i]); }
		else if(arg === "--slow-ms") { args.slowMs = Number(argv[++i]); }
		else if(arg === "--chunk-bytes") { args.chunkBytes = Number(argv[++i]); }
		else if(arg === "--log") { args.log = path.resolve(argv[++i]); }
	}
	return args;
}

const args = parseArgs(process.argv);
const contentType = {
	".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",
	".pdf":"application/pdf",".svg":"image/svg+xml",".txt":"text/plain",".json":"application/json"
};

function logEvent(event) {
	const line = JSON.stringify({at:new Date().toISOString(),...event});
	process.stdout.write(line + "\n");
	if(args.log) {
		fs.appendFileSync(args.log,line + "\n","utf8");
	}
}

function safeJoin(root,requestPath) {
	const decoded = decodeURIComponent(requestPath.split("?")[0]);
	const resolved = path.resolve(root,"." + decoded);
	const rootResolved = path.resolve(root);
	if(resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
		return null;
	}
	return resolved;
}

function sendError(response,status,message) {
	response.writeHead(status,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});
	response.end(message);
}

function streamSlow(response,file,start,end,headers,requestId) {
	const length = end - start + 1;
	response.writeHead(headers.status,headers.headers);
	let offset = start;
	const readNext = () => {
		if(response.destroyed || response.writableEnded) { return; }
		const chunkEnd = Math.min(offset + args.chunkBytes - 1,end);
		const stream = fs.createReadStream(file,{start:offset,end:chunkEnd});
		stream.on("error",(err) => {
			logEvent({type:"stream-error",requestId,error:err.message});
			response.destroy(err);
		});
		stream.on("data",(chunk) => {
			response.write(chunk);
		});
		stream.on("end",() => {
			offset = chunkEnd + 1;
			if(offset > end) {
				response.end();
				logEvent({type:"response-complete",requestId,bytes:length});
			} else {
				setTimeout(readNext,args.slowMs);
			}
		});
	};
	readNext();
}

const server = http.createServer((request,response) => {
	const requestId = Math.random().toString(36).slice(2,10);
	const url = new URL(request.url,"http://127.0.0.1");
	const file = safeJoin(args.root,url.pathname);
	logEvent({type:"request",requestId,method:request.method,path:url.pathname,range:request.headers.range || null,userAgent:request.headers["user-agent"] || null});
	if(!file) { return sendError(response,404,"Not found"); }
	fs.stat(file,(err,stat) => {
		if(err || !stat.isFile()) { return sendError(response,404,"Not found"); }
		const type = contentType[path.extname(file).toLowerCase()] || "application/octet-stream";
		const rangeHeader = request.headers.range;
		const rangeMatch = rangeHeader && /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
		if(rangeMatch) {
			let start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
			let end = rangeMatch[2] ? Number(rangeMatch[2]) : stat.size - 1;
			if(rangeMatch[1] === "") { start = Math.max(0,stat.size - Number(rangeMatch[2])); end = stat.size - 1; }
			if(Number.isNaN(start) || Number.isNaN(end) || start < 0 || end < start || end >= stat.size) {
				response.writeHead(416,{"Content-Range":"bytes */" + stat.size,"Content-Type":type});
				response.end();
				logEvent({type:"range-invalid",requestId,range:rangeHeader});
				return;
			}
			const headers = {
				status:206,
				headers:{
					"Content-Type":type,
					"Accept-Ranges":"bytes",
					"Content-Range":`bytes ${start}-${end}/${stat.size}`,
					"Content-Length":end - start + 1,
					"Cache-Control":"no-store"
				}
			};
			logEvent({type:"range-response",requestId,start,end,total:stat.size});
			if(request.method === "HEAD") { response.writeHead(206,headers.headers); response.end(); return; }
			streamSlow(response,file,start,end,headers,requestId);
			return;
		}
		const headers = {
			"Content-Type":type,
			"Accept-Ranges":"bytes",
			"Content-Length":stat.size,
			"Cache-Control":"no-store"
		};
		if(request.method === "HEAD") { response.writeHead(200,headers); response.end(); return; }
		logEvent({type:"full-response",requestId,bytes:stat.size});
		streamSlow(response,file,0,stat.size - 1,{status:200,headers},requestId);
	});
});

server.listen(args.port,"127.0.0.1",() => {
	const address = server.address();
	logEvent({type:"ready",port:address.port,host:address.address,root:args.root,slowMs:args.slowMs});
});

function shutdown() {
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0),1000).unref();
}
process.on("SIGTERM",shutdown);
process.on("SIGINT",shutdown);
