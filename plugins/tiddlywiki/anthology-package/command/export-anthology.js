/*\
title: $:/plugins/tiddlywiki/anthology-package/command/export-anthology.js
type: application/javascript
module-type: command

Export selected notes, their complete reference closure and the referenced
attachment blobs as a portable anthology. Two products are written: an
importable JSON product and a dependency-free offline HTML reader. Both share
one content-addressed files/ directory so identical binaries are stored once.
\*/

"use strict";

var core = require("$:/plugins/tiddlywiki/anthology-package/lib/anthology-core.js");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var http = require("http");
var https = require("https");
var URL = require("url").URL;

var TEMPLATE_TITLE = "$:/plugins/tiddlywiki/anthology-package/reader-template.html";
var APP_TITLE = "$:/plugins/tiddlywiki/anthology-package/reader-app.js";

var DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
var DEFAULT_MAX_PRODUCT_BYTES = 96 * 1024 * 1024;
var DEFAULT_MAX_MEMORY_BYTES = 96 * 1024 * 1024;

exports.info = {
	name:"export-anthology",
	synchronous:false,
	namedParameterMode:true
};

var Command = function(params,commander,callback) {
	this.params = params || {};
	this.commander = commander;
	this.callback = callback;
};

Command.prototype.execute = function() {
	var self = this;
	var params = this.params;
	var titles = String(params.title || params.titles || params.roots || params.selection || "").split(",").map(function(title) {
		return title.trim();
	}).filter(Boolean);
	var outDir = path.resolve(params.out || path.join(this.commander.outputPath,"anthology-package"));
	var options = {
		wiki:this.commander.wiki,
		sourceRoot:params.sourceRoot || this.commander.outputPath,
		outDir:outDir,
		titles:titles,
		filter:params.filter,
		format:params.format || "both",
		resume:params.resume !== "no" && params.resume !== "false" && params.resume !== "0",
		maxBodyBytes:numParam(params.maxBodyBytes,DEFAULT_MAX_BODY_BYTES),
		maxProductBytes:numParam(params.maxProductBytes,DEFAULT_MAX_PRODUCT_BYTES),
		maxMemoryBytes:numParam(params.maxMemoryBytes,DEFAULT_MAX_MEMORY_BYTES),
		log:function(message) { self.commander.streams.output.write(message + "\n"); },
		error:function(message) { self.commander.streams.error.write(message + "\n"); }
	};
	exportAnthology(options).then(function(stats) {
		self.commander.streams.output.write("Anthology package written: " + stats.outDir + "\n");
		self.commander.streams.output.write(JSON.stringify(stats.summary,null,2) + "\n");
		self.callback(null);
	},function(err) {
		self.commander.streams.error.write("export-anthology failed: " + (err && err.stack || err) + "\n");
		self.callback(err);
	});
};

exports.Command = Command;

function numParam(value,fallback) {
	var number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : fallback;
}

function sha256String(value) {
	return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256FileStream(filename) {
	var hash = crypto.createHash("sha256");
	var fd = fs.openSync(filename,"r");
	var buffer = Buffer.allocUnsafe(1024 * 1024);
	try {
		var bytes;
		while((bytes = fs.readSync(fd,buffer,0,buffer.length,null)) > 0) {
			hash.update(buffer.subarray(0,bytes));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function ensureDir(dir) {
	fs.mkdirSync(dir,{recursive:true});
}

function writeJsonAtomic(filename,value,spaces) {
	ensureDir(path.dirname(filename));
	var temporary = filename + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
	fs.writeFileSync(temporary,JSON.stringify(value,null,spaces === undefined ? 2 : spaces) + "\n","utf8");
	fs.renameSync(temporary,filename);
}

function writeTextAtomic(filename,value) {
	ensureDir(path.dirname(filename));
	var temporary = filename + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
	fs.writeFileSync(temporary,value,"utf8");
	fs.renameSync(temporary,filename);
}

function escapeHtml(value) {
	return core.escapeHtml(value);
}

function contentTypeInfo(type) {
	return (typeof $tw !== "undefined" && $tw.config && $tw.config.contentTypeInfo && $tw.config.contentTypeInfo[type]) || {};
}

function isBinaryFields(fields) {
	var info = contentTypeInfo(fields && fields.type);
	return Boolean(info && info.encoding === "base64");
}

function extensionForType(type) {
	var info = contentTypeInfo(type);
	var extension = info.extension;
	if(Array.isArray(extension)) {
		extension = extension[0];
	}
	return extension || ".bin";
}

function extensionForMime(mime) {
	var map = {
		"image/png":".png","image/jpeg":".jpg","image/jpg":".jpg","image/gif":".gif",
		"image/webp":".webp","image/svg+xml":".svg","image/x-icon":".ico",
		"application/pdf":".pdf","application/zip":".zip","application/json":".json",
		"text/html":".html","text/plain":".txt","text/css":".css",
		"application/javascript":".js","application/octet-stream":".bin"
	};
	var clean = String(mime || "").split(";")[0].trim().toLowerCase();
	return map[clean] || null;
}

function inferExtension(source,mediaType) {
	var fromType = extensionForMime(mediaType);
	if(fromType) {
		return fromType;
	}
	try {
		var pathname = new URL(source).pathname;
		var ext = path.extname(pathname).toLowerCase();
		if(/^\.[a-z0-9]{1,8}$/.test(ext)) {
			return ext;
		}
	} catch(e) {}
	return ".bin";
}

function urlKey(value) {
	var info = core.safeUrl(value);
	return info.ok ? info.url : String(value || "");
}

function collectClosure(wiki,seedTitles,options) {
	var included = new Map();
	var blocked = [];
	var unresolved = [];
	var resources = new Map();
	var queued = new Set();
	var queue = [];
	function enqueue(title,via) {
		if(title && !queued.has(title)) {
			queued.add(title);
			queue.push({title:title,via:via});
		}
	}
	seedTitles.forEach(function(title) { enqueue(title,"selected"); });
	function addResource(source,mediaType,referencedBy) {
		var key = urlKey(source);
		var resource = resources.get(key);
		if(!resource) {
			resource = {
				key:key,
				source:key,
				mediaType:mediaType || null,
				referencedBy:[],
				asset:null
			};
			resources.set(key,resource);
		}
		if(referencedBy && resource.referencedBy.indexOf(referencedBy) === -1) {
			resource.referencedBy.push(referencedBy);
		}
		if(mediaType && !resource.mediaType) {
			resource.mediaType = mediaType;
		}
		return resource;
	}
	while(queue.length) {
		var item = queue.shift();
		var title = item.title;
		var tiddler = wiki.getTiddler(title);
		if(!tiddler) {
			unresolved.push({title:title,via:item.via,reason:"missing-in-source-wiki"});
			continue;
		}
		var reason = core.protectedReason(tiddler.fields);
		if(reason) {
			if(!blocked.some(function(entry) { return entry.title === title; })) {
				blocked.push({title:title,reason:reason,via:item.via});
				if(options.log) {
					options.log("Excluded protected reference: " + title + " (" + reason + ")");
				}
			}
			continue;
		}
		var sanitized = core.sanitizeFields(tiddler.fields);
		var entry = {
			title:title,
			fields:sanitized.fields,
			originalFields:core.cloneFields(sanitized.fields),
			via:item.via,
			binary:isBinaryFields(sanitized.fields)
		};
		included.set(title,entry);
		if(entry.binary) {
			if(typeof entry.fields._canonical_uri === "string" && entry.fields._canonical_uri.trim()) {
				entry.asset = addResource(entry.fields._canonical_uri,entry.fields.type,title);
			} else if(typeof entry.fields.text === "string" && entry.fields.text.trim()) {
				entry.embedded = true;
			} else {
				unresolved.push({title:title,via:item.via,reason:"binary-tiddler-without-source"});
			}
		}
		var refs = core.extractReferencesFromFields(sanitized.fields);
		refs.forEach(function(ref) {
			if(core.isExternalReference(ref.target)) {
				addResource(ref.target,null,title);
				return;
			}
			var targetTitle = core.titleFromReference(ref.target);
			if(!targetTitle || targetTitle === title) {
				return;
			}
			var targetTiddler = wiki.getTiddler(targetTitle);
			if(!targetTiddler) {
				if(!unresolved.some(function(entry) { return entry.title === targetTitle && entry.via === title; })) {
					unresolved.push({title:targetTitle,via:title,reason:"missing-target",rule:ref.rule});
				}
				return;
			}
			var blockReason = core.protectedReason(targetTiddler.fields);
			if(blockReason) {
				if(!blocked.some(function(entry) { return entry.title === targetTitle; })) {
					blocked.push({title:targetTitle,reason:blockReason,via:title});
					if(options.log) {
						options.log("Blocked dependency traversal into protected tiddler: " + targetTitle + " (" + blockReason + ")");
					}
				}
				return;
			}
			enqueue(targetTitle,title);
		});
	}
	return {
		included:Array.from(included.values()),
		blocked:blocked,
		unresolved:unresolved,
		resources:Array.from(resources.values())
	};
}

function MemoryMeter(limit) {
	this.limit = limit;
	this.baseline = process.memoryUsage();
	this.peak = 0;
	this.timer = null;
	this.samples = 0;
}

MemoryMeter.prototype.start = function() {
	var self = this;
	this.baseline = process.memoryUsage();
	this.timer = setInterval(function() {
		var usage = process.memoryUsage();
		self.samples++;
		var extra = Math.max(0,usage.heapUsed - self.baseline.heapUsed) +
			Math.max(0,usage.external - self.baseline.external) +
			Math.max(0,usage.arrayBuffers - self.baseline.arrayBuffers);
		if(extra > self.peak) {
			self.peak = extra;
		}
	},25);
	if(this.timer.unref) {
		this.timer.unref();
	}
};

MemoryMeter.prototype.stop = function() {
	if(this.timer) {
		clearInterval(this.timer);
		this.timer = null;
	}
	var usage = process.memoryUsage();
	var extra = Math.max(0,usage.heapUsed - this.baseline.heapUsed) +
		Math.max(0,usage.external - this.baseline.external) +
		Math.max(0,usage.arrayBuffers - this.baseline.arrayBuffers);
	if(extra > this.peak) {
		this.peak = extra;
	}
	return {
		peakBytes:this.peak,
		limitBytes:this.limit,
		ok:this.peak <= this.limit,
		samples:this.samples,
		baseline:{heapUsed:this.baseline.heapUsed,external:this.baseline.external,arrayBuffers:this.baseline.arrayBuffers}
	};
};

function iterateBase64Chunks(text,chunkCharacters,callback) {
	var source = String(text || "");
	var clean = "";
	var sliceSize = 4 * 1024 * 1024;
	for(var offset = 0; offset < source.length; offset += sliceSize) {
		var slice = source.slice(offset,offset + sliceSize).replace(/\s+/g,"");
		clean += slice;
		var usable = clean.length - (clean.length % 4);
		if(usable >= chunkCharacters) {
			var buffer = Buffer.from(clean.slice(0,usable),"base64");
			callback(buffer);
			clean = clean.slice(usable);
		}
	}
	if(clean.length) {
		var tail = clean.length - (clean.length % 4);
		if(tail) {
			callback(Buffer.from(clean.slice(0,tail),"base64"));
		}
	}
}

function hashEmbeddedBase64(text) {
	var hash = crypto.createHash("sha256");
	var bytes = 0;
	iterateBase64Chunks(text,1024 * 1024,function(buffer) {
		hash.update(buffer);
		bytes += buffer.length;
	});
	return {sha256:hash.digest("hex"),bytes:bytes};
}

function writeEmbeddedBase64(text,filename) {
	var fd = fs.openSync(filename,"w");
	try {
		iterateBase64Chunks(text,1024 * 1024,function(buffer) {
			fs.writeSync(fd,buffer,0,buffer.length);
		});
	} finally {
		fs.closeSync(fd);
	}
}

function copyLocalFile(sourcePath,temporary,startOffset) {
	var hash = crypto.createHash("sha256");
	var sourceFd = fs.openSync(sourcePath,"r");
	var targetFd = fs.openSync(temporary,startOffset > 0 ? "a" : "w");
	var buffer = Buffer.allocUnsafe(1024 * 1024);
	var bytes = 0;
	try {
		if(startOffset > 0) {
			// Rehash the existing partial so the final name is content addressed.
			var existingBuffer = Buffer.allocUnsafe(1024 * 1024);
			var existingFd = fs.openSync(temporary,"r");
			try {
				var read;
				while((read = fs.readSync(existingFd,existingBuffer,0,existingBuffer.length,null)) > 0) {
					hash.update(existingBuffer.subarray(0,read));
					bytes += read;
				}
			} finally {
				fs.closeSync(existingFd);
			}
		}
		var position = startOffset;
		var offset;
		while((offset = fs.readSync(sourceFd,buffer,0,buffer.length,position)) > 0) {
			fs.writeSync(targetFd,buffer.subarray(0,offset),0,offset);
			hash.update(buffer.subarray(0,offset));
			bytes += offset;
			position += offset;
		}
	} finally {
		fs.closeSync(sourceFd);
		try { fs.closeSync(targetFd); } catch(e) {}
	}
	return {sha256:hash.digest("hex"),bytes:bytes};
}

function downloadHttpResource(resource,temporary,resume,log) {
	return new Promise(function(resolve,reject) {
		var startOffset = 0;
		if(resume && fs.existsSync(temporary)) {
			try { startOffset = fs.statSync(temporary).size; } catch(e) { startOffset = 0; }
		}
		var parsed = new URL(resource.source);
		var transport = parsed.protocol === "https:" ? https : http;
		var headers = {};
		if(startOffset > 0) {
			headers.Range = "bytes=" + startOffset + "-";
		}
		var request = transport.get(parsed,{headers:headers},function(response) {
			if(startOffset > 0 && response.statusCode === 416) {
				// Already complete.
				response.resume();
				resolve({sha256:sha256FileStream(temporary),bytes:fs.statSync(temporary).size});
				return;
			}
			if(response.statusCode !== 200 && response.statusCode !== 206) {
				response.resume();
				reject(new Error("HTTP " + response.statusCode + " for " + resource.source));
				return;
			}
			var append = startOffset > 0 && response.statusCode === 206;
			var hash = crypto.createHash("sha256");
			var bytes = 0;
			if(append) {
				var existingBuffer = Buffer.allocUnsafe(1024 * 1024);
				var existingFd = fs.openSync(temporary,"r");
				try {
					var read;
					while((read = fs.readSync(existingFd,existingBuffer,0,existingBuffer.length,null)) > 0) {
						hash.update(existingBuffer.subarray(0,read));
						bytes += read;
					}
				} finally {
					fs.closeSync(existingFd);
				}
			}
			var fd = fs.openSync(temporary,append ? "a" : "w");
			var stream = response;
			var finished = false;
			stream.on("data",function(chunk) {
				fs.writeSync(fd,chunk,0,chunk.length);
				hash.update(chunk);
				bytes += chunk.length;
			});
			stream.on("end",function() {
				if(finished) { return; }
				finished = true;
				fs.closeSync(fd);
				if(log) { log("Downloaded " + resource.source + " (" + bytes + " bytes)"); }
				resolve({sha256:hash.digest("hex"),bytes:bytes});
			});
			stream.on("error",function(err) {
				if(finished) { return; }
				finished = true;
				try { fs.closeSync(fd); } catch(e) {}
				reject(err);
			});
		});
		request.on("error",reject);
		request.setTimeout(30000,function() {
			request.destroy(new Error("Timeout downloading " + resource.source));
		});
	});
}

function dataUriBytes(uri) {
	var comma = uri.indexOf(",");
	if(comma < 0) {
		return {sha256:sha256String(uri),bytes:0};
	}
	var meta = uri.slice(0,comma);
	var payload = uri.slice(comma + 1);
	if(/;base64/i.test(meta)) {
		return hashEmbeddedBase64(decodeURIComponent(payload));
	}
	return {sha256:sha256String(payload),bytes:core.byteLength(payload)};
}

function writeDataUri(uri,filename) {
	var comma = uri.indexOf(",");
	var meta = uri.slice(0,comma);
	var payload = uri.slice(comma + 1);
	if(/;base64/i.test(meta)) {
		writeEmbeddedBase64(decodeURIComponent(payload),filename);
	} else {
		fs.writeFileSync(filename,decodeURIComponent(payload),"utf8");
	}
}

function resolveLocalSource(source,sourceRoot) {
	var raw = String(source || "");
	if(raw.indexOf("file://") === 0) {
		try { return require("url").fileURLToPath(raw); } catch(e) { return null; }
	}
	if(/^[A-Za-z]:[\\/]/.test(raw) || raw.indexOf("/") === 0) {
		return raw;
	}
	if(sourceRoot) {
		return path.resolve(sourceRoot,raw);
	}
	return null;
}

function acquireResource(resource,outDir,sourceRoot,resume,log) {
	ensureDir(path.join(outDir,"files"));
	var mediaType = resource.mediaType || "";
	var extension = inferExtension(resource.source,mediaType);
	var id = sha256String(resource.key).slice(0,16);
	var temporary = path.join(outDir,"files",".part-" + id + extension);
	var result;
	if(resource.source.indexOf("data:") === 0) {
		result = dataUriBytes(resource.source);
		writeDataUri(resource.source,temporary);
	} else if(/^https?:/i.test(resource.source)) {
		result = downloadHttpResource(resource,temporary,resume,log);
		if(result && typeof result.then === "function") {
			return result.then(function(info) {
				return finishResource(resource,info,temporary,outDir);
			});
		}
	} else {
		var local = resolveLocalSource(resource.source,sourceRoot);
		if(!local || !fs.existsSync(local)) {
			throw new Error("Cannot find referenced local resource " + resource.source);
		}
		var startOffset = 0;
		if(resume && fs.existsSync(temporary)) {
			try { startOffset = fs.statSync(temporary).size; } catch(e) { startOffset = 0; }
		}
		if(startOffset > 0) {
			log && log("Resuming file resource " + id + " from byte " + startOffset);
		}
		result = copyLocalFile(local,temporary,startOffset);
	}
	return finishResource(resource,result,temporary,outDir);
}

function finishResource(resource,info,temporary,outDir) {
	var extension = inferExtension(resource.source,resource.mediaType);
	var filename = "files/" + info.sha256 + extension;
	var target = path.join(outDir,filename);
	if(fs.existsSync(target) && fs.statSync(target).size === info.bytes) {
		try { fs.unlinkSync(temporary); } catch(e) {}
	} else {
		fs.renameSync(temporary,target);
	}
	var asset = {
		path:filename,
		sha256:info.sha256,
		bytes:info.bytes,
		status:"complete",
		mediaType:resource.mediaType || mimeFromExtension(extension),
		sources:resource.referencedBy || []
	};
	return asset;
}

function mimeFromExtension(extension) {
	var map = {
		".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",
		".webp":"image/webp",".svg":"image/svg+xml",".ico":"image/x-icon",
		".pdf":"application/pdf",".zip":"application/zip",".json":"application/json",
		".html":"text/html",".txt":"text/plain",".css":"text/css",".js":"application/javascript"
	};
	return map[String(extension || "").toLowerCase()] || "application/octet-stream";
}

function assetFileSize(outDir) {
	var filesDir = path.join(outDir,"files");
	var total = 0;
	if(fs.existsSync(filesDir)) {
		fs.readdirSync(filesDir).forEach(function(name) {
			var full = path.join(filesDir,name);
			var stat = fs.lstatSync(full);
			if(stat.isFile()) {
				total += stat.size;
			}
		});
	}
	return total;
}

function measureProduct(rootDir) {
	var visited = new Set();
	function walk(dir) {
		var real = fs.realpathSync(dir);
		if(visited.has(real)) {
			return 0;
		}
		visited.add(real);
		var total = 0;
		fs.readdirSync(dir).forEach(function(name) {
			var full = path.join(dir,name);
			var stat = fs.lstatSync(full);
			if(stat.isSymbolicLink()) {
				var target = fs.statSync(full);
				if(target.isDirectory()) {
					total += walk(full);
				} else {
					total += target.size;
				}
			} else if(stat.isDirectory()) {
				total += walk(full);
			} else if(stat.isFile()) {
				total += stat.size;
			}
		});
		return total;
	}
	return walk(rootDir);
}

function makeSymlink(target,linkPath) {
	try {
		fs.rmSync(linkPath,{force:true,recursive:false});
	} catch(e) {}
	ensureDir(path.dirname(linkPath));
	try {
		fs.symlinkSync(target,linkPath,"dir");
	} catch(e) {
		// Windows without symlink permission: leave the shared files directory
		// as the only copy. The top-level files/ remains complete.
	}
}

function bodyBytes(entries) {
	var total = 0;
	entries.forEach(function(entry) {
		if(!entry.binary && !entry.synthetic) {
			total += core.byteLength(entry.fields.text || "");
		}
	});
	return total;
}

function buildTiddlerArray(entries,metadata) {
	var tiddlers = entries.filter(function(entry) { return !entry.synthetic; }).map(function(entry) {
		return entry.packageFields;
	});
	tiddlers.push(core.buildMetadata(metadata));
	return tiddlers;
}

function safeJsonForHtml(value) {
	return JSON.stringify(value).replace(/</g,"\\u003c").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");
}

function buildReaderHtml(wiki,readerData) {
	var template = wiki.getTiddlerText(TEMPLATE_TITLE,"");
	var app = wiki.getTiddlerText(APP_TITLE,"");
	if(!template || !app) {
		throw new Error("Anthology reader template or application tiddler is missing");
	}
	return template.replace(/{{ANTHOLOGY_DATA}}/g,function() { return safeJsonForHtml(readerData); })
		.replace(/{{ANTHOLOGY_APP}}/g,function() { return app; })
		.replace(/{{PACKAGE_TITLE}}/g,function() { return escapeHtml(readerData.title || "离线选集"); })
		.replace(/{{PACKAGE_GENERATED}}/g,function() { return escapeHtml(readerData.generated || ""); });
}

function copyProductFiles(outDir,productDir) {
	ensureDir(productDir);
	makeSymlink(path.relative(productDir,path.join(outDir,"files")),path.join(productDir,"files"));
}

function readmeText(summary,metadata) {
	var lines = [];
	lines.push("# 离线选集 / Offline anthology");
	lines.push("");
	lines.push("包 ID: `" + metadata.packageId + "`");
	lines.push("");
	lines.push("## 使用");
	lines.push("");
	lines.push("* 直接打开 `index.html`，断网即可阅读、编辑并导出回迁 JSON。");
	lines.push("* `tiddlers.json` 可通过 TiddlyWiki 的 Import 入口原样重新导入；导入预览会按基线做三方合并。");
	lines.push("* `files/` 是内容寻址附件目录，相同 SHA-256 的二进制只保存一份。");
	lines.push("");
	lines.push("## 核对");
	lines.push("");
	lines.push("* 选集根: " + metadata.selectedTitles.length + " 篇");
	lines.push("* 实际引用闭包: " + metadata.includedTitles.length + " 篇");
	lines.push("* 正文合计: " + metadata.bodyBytes + " 字节（上限 " + metadata.budgets.maxBodyBytes + "）");
	lines.push("* 唯一附件: " + summary.uniqueAssetBytes + " 字节 / " + summary.assetCount + " 个");
	lines.push("* JSON 成品: " + summary.jsonProductBytes + " 字节");
	lines.push("* HTML 成品: " + summary.htmlProductBytes + " 字节");
	lines.push("");
	lines.push("被排除的私密/草稿/凭据引用只在 `manifest.json` 的审计记录中留下标题和原因，不会进入正文或附件。");
	return lines.join("\n") + "\n";
}

function createPlaceholder(outDir,mediaType) {
	var file = path.join(outDir,"files",path.basename(core.PLACEHOLDER_PATH));
	if(fs.existsSync(file)) {
		return;
	}
	ensureDir(path.dirname(file));
	var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240" viewBox="0 0 640 240"><rect width="640" height="240" fill="#f4f4f4"/><text x="320" y="125" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#555">未收录或受限的资源 / Resource not included</text></svg>';
	fs.writeFileSync(file,svg,"utf8");
}

async function exportAnthology(options) {
	var wiki = options.wiki;
	var outDir = options.outDir;
	var titles = options.titles || [];
	if(options.filter) {
		wiki.filterTiddlers(options.filter).forEach(function(title) {
			if(titles.indexOf(title) === -1) {
				titles.push(title);
			}
		});
	}
	if(!titles.length) {
		throw new Error("No anthology roots selected: pass title=... or filter=...");
	}
	var meter = new MemoryMeter(options.maxMemoryBytes);
	meter.start();
	ensureDir(outDir);
	ensureDir(path.join(outDir,"files"));
	options.log && options.log("Collecting actual references from: " + titles.join(", "));
	var closure = collectClosure(wiki,titles,options);
	if(!closure.included.length) {
		throw new Error("The selected roots did not resolve to any included tiddler");
	}
	// Convert binary tiddlers and external references into content-addressed files.
	var urlMap = new Map();
	var assetBySource = new Map();
	var assets = [];
	var entryByTitle = new Map();
	closure.included.forEach(function(entry) {
		entryByTitle.set(entry.title,entry);
		if(entry.asset) {
			entry.assetKey = entry.asset.key;
		}
	});
	for(var r = 0; r < closure.resources.length; r++) {
		var resource = closure.resources[r];
		var asset;
		if(assetBySource.has(resource.key)) {
			asset = assetBySource.get(resource.key);
		} else {
			if(resource.source.indexOf("data:") === 0 && !resource.mediaType) {
				resource.mediaType = resource.source.slice(5,resource.source.indexOf(";")) || null;
			}
			asset = await acquireResource(resource,outDir,options.sourceRoot,options.resume,options.log);
			assetBySource.set(resource.key,asset);
			assets.push(asset);
			options.log && options.log("Captured resource " + resource.source + " -> " + asset.path + " (" + asset.bytes + " bytes, sha256:" + asset.sha256.slice(0,12) + ")");
		}
		urlMap.set(resource.key,asset.path);
	}
	// Embedded binary tiddlers are decoded in bounded chunks, hashed and folded
	// into the same content-addressed store.
	for(var e = 0; e < closure.included.length; e++) {
		var entry = closure.included[e];
		if(!entry.embedded) {
			continue;
		}
		var info = hashEmbeddedBase64(entry.fields.text);
		var extension = extensionForType(entry.fields.type);
		var embeddedPath = "files/" + info.sha256 + extension;
		var embeddedTarget = path.join(outDir,embeddedPath);
		if(!fs.existsSync(embeddedTarget) || fs.statSync(embeddedTarget).size !== info.bytes) {
			var temp = embeddedTarget + ".tmp-" + process.pid;
			writeEmbeddedBase64(entry.fields.text,temp);
			fs.renameSync(temp,embeddedTarget);
		}
		var embeddedAsset = {
			path:embeddedPath,
			sha256:info.sha256,
			bytes:info.bytes,
			status:"complete",
			mediaType:entry.fields.type || mimeFromExtension(extension),
			sources:[entry.title]
		};
		var existing = assets.find(function(item) { return item.sha256 === info.sha256; });
		if(existing) {
			existing.sources = Array.from(new Set(existing.sources.concat([entry.title])));
			embeddedAsset = existing;
		} else {
			assets.push(embeddedAsset);
		}
		entry.embeddedPath = embeddedAsset.path;
		options.log && options.log("Captured embedded binary " + entry.title + " -> " + embeddedAsset.path + " (" + embeddedAsset.bytes + " bytes)");
	}
	// Collapse assets that reached the store through different source URLs but
	// have the same content hash. The on-disk file is already content-addressed;
	// this also keeps the manifest and budget accounting honest.
	var dedupedAssets = [];
	var assetByPath = new Map();
	assets.forEach(function(asset) {
		var existing = assetByPath.get(asset.path);
		if(existing) {
			existing.sources = Array.from(new Set(existing.sources.concat(asset.sources || [])));
			if(!existing.mediaType && asset.mediaType) {
				existing.mediaType = asset.mediaType;
			}
		} else {
			assetByPath.set(asset.path,asset);
			dedupedAssets.push(asset);
		}
	});
	assets = dedupedAssets;
	createPlaceholder(outDir);
	var placeholderStat = fs.statSync(path.join(outDir,core.PLACEHOLDER_PATH));
	if(!assets.some(function(asset) { return asset.path === core.PLACEHOLDER_PATH; })) {
		assets.push({
			path:core.PLACEHOLDER_PATH,
			sha256:sha256FileStream(path.join(outDir,core.PLACEHOLDER_PATH)),
			bytes:placeholderStat.size,
			status:"complete",
			mediaType:"image/svg+xml",
			sources:["restricted-or-unresolved-reference"]
		});
	}
	var includedTitles = new Set(closure.included.map(function(item) { return item.title; }));
	var blockedTitles = new Set(closure.blocked.map(function(item) { return item.title; }));
	var unresolvedTitles = new Set(closure.unresolved.map(function(item) { return item.title; }));
	var rewrites = {};
	var packageEntries = [];
	closure.included.forEach(function(entry) {
		var records = [];
		var fields = core.cloneFields(entry.fields);
		if(entry.binary) {
			delete fields.text;
			if(entry.embeddedPath) {
				fields._canonical_uri = entry.embeddedPath;
			} else if(entry.assetKey && urlMap.has(entry.assetKey)) {
				fields._canonical_uri = urlMap.get(entry.assetKey);
			}
			entry.baseFields = core.cloneFields(fields);
		} else {
			fields.text = core.rewriteReferencesInText(fields.text,{
				includedTitles:includedTitles,
				blockedTitles:blockedTitles,
				urlMap:urlMap,
				records:records
			});
			entry.baseFields = core.cloneFields(entry.fields);
			if(records.length) {
				rewrites[entry.title] = records;
			}
		}
		entry.packageFields = fields;
		packageEntries.push(entry);
	});
	var needsNotice = closure.blocked.length > 0;
	var needsUnresolved = closure.unresolved.length > 0;
	var syntheticEntries = [];
	if(needsNotice) {
		var notice = core.noticeTiddler(core.NOTICE_TITLE);
		notice["offline-anthology-synthetic"] = "yes";
		syntheticEntries.push({title:notice.title,fields:notice,packageFields:notice,baseFields:notice,synthetic:true,binary:false});
	}
	if(needsUnresolved) {
		var unresolved = core.noticeTiddler(core.UNRESOLVED_TITLE);
		unresolved["offline-anthology-synthetic"] = "yes";
		syntheticEntries.push({title:unresolved.title,fields:unresolved,packageFields:unresolved,baseFields:unresolved,synthetic:true,binary:false});
	}
	packageEntries = packageEntries.concat(syntheticEntries);
	var totalBody = bodyBytes(packageEntries);
	if(totalBody > options.maxBodyBytes) {
		throw new Error("Anthology body budget exceeded: " + totalBody + " > " + options.maxBodyBytes + " bytes");
	}
	var base = {};
	packageEntries.forEach(function(entry) {
		if(entry.synthetic) {
			return;
		}
		var baseFields = entry.baseFields || entry.fields;
		base[entry.title] = {
			fields:baseFields,
			hash:core.fieldHash(baseFields),
			binary:Boolean(entry.binary),
			binarySha256:entry.binary ? (assets.find(function(asset) { return asset.path === entry.packageFields._canonical_uri; }) || {}).sha256 || null : null
		};
	});
	var packageId = "anth-" + core.hashString(titles.join("\u0000") + "\u0000" + assets.map(function(asset) { return asset.sha256; }).join(","));
	var metadata = {
		format:core.FORMAT,
		packageId:packageId,
		exportedAt:new Date().toISOString(),
		selectedTitles:titles.slice(),
		includedTitles:closure.included.map(function(item) { return item.title; }),
		excludedTitles:closure.blocked.map(function(item) { return item.title; }),
		blocked:closure.blocked,
		unresolved:closure.unresolved,
		bodyBytes:totalBody,
		budgets:{
			maxBodyBytes:options.maxBodyBytes,
			maxProductBytes:options.maxProductBytes,
			maxMemoryBytes:options.maxMemoryBytes
		},
		base:base,
		rewrites:rewrites,
		assets:assets.map(function(asset) {
			return {path:asset.path,sha256:asset.sha256,bytes:asset.bytes,status:asset.status || "complete",mediaType:asset.mediaType,sources:asset.sources};
		}),
		files:{
			uniqueAssetBytes:assets.reduce(function(total,asset) { return total + asset.bytes; },0),
			assetCount:assets.length
		}
	};
	var tiddlerArray = buildTiddlerArray(packageEntries,metadata);
	var manifest = {
		format:core.FORMAT,
		packageId:packageId,
		generated:metadata.exportedAt,
		selectedTitles:titles,
		includedTitles:metadata.includedTitles,
		excludedTitles:metadata.excludedTitles,
		bodyBytes:totalBody,
		assets:metadata.assets,
		budgets:metadata.budgets
	};
	// Verify the importable payload before writing any product.
	var verification = core.verifyPackageData({
		format:core.FORMAT,
		selectedTitles:titles,
		tiddlers:packageEntries.map(function(entry) { return entry.packageFields; }),
		assets:metadata.assets,
		excludedTitles:metadata.excludedTitles
	});
	if(!verification.ok) {
		throw new Error("Anthology verification failed: " + verification.issues.map(function(issue) { return issue.check + " " + issue.details; }).join("; "));
	}
	var format = String(options.format || "both").toLowerCase();
	var wantJson = format === "both" || format === "json" || format === "tiddlers";
	var wantHtml = format === "both" || format === "html" || format === "reader";
	var summary = {
		packageId:packageId,
		selectedTitles:titles.length,
		tiddlerCount:packageEntries.length,
		includedCount:closure.included.length,
		blockedCount:closure.blocked.length,
		unresolvedCount:closure.unresolved.length,
		bodyBytes:totalBody,
		assetCount:assets.length,
		uniqueAssetBytes:metadata.files.uniqueAssetBytes,
		jsonProductBytes:0,
		htmlProductBytes:0,
		verification:verification.summary,
		memory:null
	};
	var jsonText = null,htmlText = null;
	if(wantJson) {
		jsonText = JSON.stringify(tiddlerArray,null,2) + "\n";
		writeTextAtomic(path.join(outDir,"tiddlers.json"),jsonText);
		writeJsonAtomic(path.join(outDir,"manifest.json"),manifest);
		writeTextAtomic(path.join(outDir,"README.md"),readmeText(summary,metadata));
		var jsonProductDir = path.join(outDir,"json");
		ensureDir(jsonProductDir);
		copyProductFiles(outDir,jsonProductDir);
		writeTextAtomic(path.join(jsonProductDir,"tiddlers.json"),jsonText);
		writeJsonAtomic(path.join(jsonProductDir,"manifest.json"),manifest);
		writeTextAtomic(path.join(jsonProductDir,"README.md"),readmeText(summary,metadata));
	}
	if(wantHtml) {
		var readerData = {
			format:core.FORMAT,
			title:"选集 · " + titles.join(" / "),
			packageId:packageId,
			generated:metadata.exportedAt,
			selectedTitles:titles,
			includedTitles:metadata.includedTitles,
			excludedTitles:metadata.excludedTitles,
			blocked:metadata.blocked,
			unresolved:metadata.unresolved,
			bodyBytes:totalBody,
			assets:metadata.assets,
			budgets:metadata.budgets,
			files:metadata.files,
			base:base,
			rewrites:rewrites,
			tiddlers:packageEntries.map(function(entry) {
				var fields = core.cloneFields(entry.packageFields);
				fields["_anthology-title"] = entry.title;
				return fields;
			})
		};
		htmlText = buildReaderHtml(wiki,readerData);
		writeTextAtomic(path.join(outDir,"index.html"),htmlText);
		if(!wantJson) {
			writeJsonAtomic(path.join(outDir,"manifest.json"),manifest);
			writeTextAtomic(path.join(outDir,"README.md"),readmeText(summary,metadata));
		}
		var htmlProductDir = path.join(outDir,"html");
		ensureDir(htmlProductDir);
		copyProductFiles(outDir,htmlProductDir);
		writeTextAtomic(path.join(htmlProductDir,"index.html"),htmlText);
		writeJsonAtomic(path.join(htmlProductDir,"manifest.json"),manifest);
		writeTextAtomic(path.join(htmlProductDir,"README.md"),readmeText(summary,metadata));
	}
	if(wantJson) {
		summary.jsonProductBytes = measureProduct(path.join(outDir,"json"));
	}
	if(wantHtml) {
		summary.htmlProductBytes = measureProduct(path.join(outDir,"html"));
	}
	if(summary.jsonProductBytes > options.maxProductBytes) {
		throw new Error("JSON product budget exceeded: " + summary.jsonProductBytes + " > " + options.maxProductBytes);
	}
	if(summary.htmlProductBytes > options.maxProductBytes) {
		throw new Error("HTML product budget exceeded: " + summary.htmlProductBytes + " > " + options.maxProductBytes);
	}
	var memory = meter.stop();
	summary.memory = memory;
	if(!memory.ok) {
		throw new Error("Export memory budget exceeded: " + memory.peakBytes + " > " + options.maxMemoryBytes);
	}
	manifest.products = {
		json:wantJson ? {bytes:summary.jsonProductBytes,entry:"json/tiddlers.json"} : null,
		html:wantHtml ? {bytes:summary.htmlProductBytes,entry:"html/index.html"} : null
	};
	manifest.memory = memory;
	writeJsonAtomic(path.join(outDir,"manifest.json"),manifest);
	if(wantJson) {
		writeJsonAtomic(path.join(outDir,"json","manifest.json"),manifest);
	}
	if(wantHtml) {
		writeJsonAtomic(path.join(outDir,"html","manifest.json"),manifest);
	}
	return {
		outDir:outDir,
		summary:summary,
		manifest:manifest,
		metadata:metadata,
		verification:verification
	};
}

exports.exportAnthology = exportAnthology;
exports.collectClosure = collectClosure;
exports.require = function(title) { return require(title); };
