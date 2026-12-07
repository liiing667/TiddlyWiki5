/*\
title: $:/plugins/tiddlywiki/offline-reading-package/command/export-reading-package.js
type: application/javascript
module-type: command

Export one or more selected tiddlers as a resumable, self-contained offline
reading package. The package contains only the selected closure, resources
actually referenced by that closure, rewritten relative links, a standalone
reader and TiddlyWiki-importable JSON.
\*/

"use strict";

var core = require("$:/plugins/tiddlywiki/offline-reading-package/lib/reading-package-core.js");
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var http = require("http");
var https = require("https");
var URL = require("url").URL;

var TEMPLATE_TITLE = "$:/plugins/tiddlywiki/offline-reading-package/reader-template.html";
var APP_TITLE = "$:/plugins/tiddlywiki/offline-reading-package/reader/reader-app.js";
var CORE_TITLE = "$:/plugins/tiddlywiki/offline-reading-package/lib/reading-package-core.js";

exports.info = {
	name: "export-reading-package",
	synchronous: false,
	namedParameterMode: true
};

var Command = function(params,commander,callback) {
	this.params = params || {};
	this.commander = commander;
	this.callback = callback;
};

Command.prototype.execute = function() {
	var self = this;
	var params = this.params;
	var outDir = path.resolve(params.out || path.join(this.commander.outputPath,"reading-package"));
	var titles = String(params.title || params.titles || "").split(",").map(function(title) {
		return title.trim();
	}).filter(Boolean);
	var options = {
		wiki: this.commander.wiki,
		outDir: outDir,
		titles: titles,
		resume: params.resume !== "no" && params.resume !== "false" && params.resume !== "0",
		slowChunkBytes: params.slowChunkBytes,
		slowChunkMs: params.slowChunkMs,
		log: function(message) { self.commander.streams.output.write(message + "\n"); },
		error: function(message) { self.commander.streams.error.write(message + "\n"); }
	};
	exportReadingPackage(options).then(function(stats) {
		self.commander.streams.output.write("Reading package written: " + stats.outDir + "\n");
		self.commander.streams.output.write(JSON.stringify(stats.summary,null,2) + "\n");
		self.callback(null);
	},function(err) {
		self.commander.streams.error.write("export-reading-package failed: " + (err && err.stack || err) + "\n");
		self.callback(err);
	});
};

exports.Command = Command;

function sha256String(value) {
	return crypto.createHash("sha256").update(value).digest("hex");
}

function sha256File(filename) {
	var hash = crypto.createHash("sha256");
	hash.update(fs.readFileSync(filename));
	return hash.digest("hex");
}

function writeJsonAtomic(filename,value) {
	fs.mkdirSync(path.dirname(filename),{recursive:true});
	var temporary = filename + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
	fs.writeFileSync(temporary,JSON.stringify(value,null,2) + "\n","utf8");
	fs.renameSync(temporary,filename);
}

function readJsonSafe(filename,fallback) {
	try {
		return JSON.parse(fs.readFileSync(filename,"utf8"));
	} catch(e) {
		return fallback;
	}
}

function escapeHtml(value) {
	return String(value == null ? "" : value).replace(/[&<>"']/g,function(ch) {
		return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch];
	});
}

function escapeAttribute(value) {
	return escapeHtml(value).replace(/`/g,"&#96;");
}

function countBy(items,key) {
	var result = {};
	items.forEach(function(item) {
		var name = item[key] || "unknown";
		result[name] = (result[name] || 0) + 1;
	});
	return result;
}

function collectGraph(wiki,seedTitles,log) {
	var included = new Map();
	var blocked = [];
	var unresolved = [];
	var resources = new Map();
	var queue = seedTitles.map(function(title) { return {title:title,via:"selected"}; });
	var queued = new Set(seedTitles);

	function addResource(rawTarget,referencedBy) {
		var info = core.safeUrl(rawTarget);
		if(!info.ok) {
			throw new Error("Cannot normalize resource reference " + rawTarget + ": " + info.reason);
		}
		var idSource = info.url;
		var id = (info.protocol === "data:" ? "d" : "r") + sha256String(idSource).slice(0,16);
		var resource = resources.get(id);
		if(!resource) {
			resource = {
				id:id,
				kind:info.protocol === "file:" ? "file" : (info.protocol === "data:" ? "data" : "http"),
				sourceUrl:info.url,
				origin:info.origin || null,
				path:null,
				partialPath:"files/" + id + ".part",
				mediaType:null,
				extension:null,
				bytes:0,
				sha256:null,
				status:"pending",
				attempts:0,
				error:null,
				etag:null,
				lastModified:null,
				referencedBy:[]
			};
			resources.set(id,resource);
		}
		if(referencedBy && resource.referencedBy.indexOf(referencedBy) === -1) {
			resource.referencedBy.push(referencedBy);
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
				log("Excluded protected reference: " + title + " (" + reason + ")");
			}
			continue;
		}
		var sanitized = core.sanitizeFields(tiddler.fields);
		included.set(title,{title:title,fields:sanitized.fields,original:tiddler.fields,via:item.via,embedded:null});

		var refs = core.extractReferencesFromFields(tiddler.fields);
		refs.forEach(function(ref) {
			if(core.isExternalReference(ref.target)) {
				addResource(ref.target,title);
				return;
			}
			var targetTitle = core.titleFromReference(ref.target);
			if(!targetTitle || targetTitle === title) {
				return;
			}
			if(!wiki.tiddlerExists(targetTitle)) {
				if(!unresolved.some(function(entry) { return entry.title === targetTitle && entry.via === title; })) {
					unresolved.push({title:targetTitle,via:title,reason:"missing-target",rule:ref.rule});
				}
				return;
			}
			var target = wiki.getTiddler(targetTitle);
			var blockReason = core.protectedReason(target.fields);
			if(blockReason) {
				if(!blocked.some(function(entry) { return entry.title === targetTitle; })) {
					blocked.push({title:targetTitle,reason:blockReason,via:title});
					log("Blocked dependency traversal into protected tiddler: " + targetTitle + " (" + blockReason + ")");
				}
				return;
			}
			if(!included.has(targetTitle) && !queued.has(targetTitle)) {
				queued.add(targetTitle);
				queue.push({title:targetTitle,via:title});
			}
		});

		// Binary tiddlers already embedded in the wiki are unpacked into the
		// package's files/ directory so that the package has one uniform
		// asset graph and readable file metadata.
		var typeInfo = $tw.config.contentTypeInfo[tiddler.fields.type];
		if(tiddler.fields.text && !tiddler.fields._canonical_uri && typeInfo && typeInfo.encoding === "base64") {
			var extension = typeInfo.extension || ".bin";
			if(Array.isArray(extension)) { extension = extension[0]; }
			var buffer = Buffer.from(String(tiddler.fields.text).replace(/\s+/g,""),"base64");
			var embeddedId = "b" + sha256String(String(tiddler.fields.text)).slice(0,16);
			var assetPath = "files/" + embeddedId + extension;
			included.get(title).embedded = {path:assetPath,buffer:buffer,mediaType:tiddler.fields.type,id:embeddedId};
			resources.set(embeddedId,{
				id:embeddedId,kind:"embedded",sourceUrl:null,origin:null,path:assetPath,
				partialPath:null,mediaType:tiddler.fields.type,extension:extension,
				bytes:buffer.length,sha256:crypto.createHash("sha256").update(buffer).digest("hex"),
				status:"complete",attempts:1,error:null,etag:null,lastModified:null,
				referencedBy:[title],buffer:buffer
			});
		}
	}

	return {
		included:Array.from(included.values()),
		blocked:blocked,
		unresolved:unresolved,
		resources:Array.from(resources.values())
	};
}

function inferExtension(resource,contentType,sourceUrl) {
	try {
		var urlPath = new URL(sourceUrl).pathname;
		var urlExtension = path.extname(urlPath).toLowerCase();
		if(/^\.[a-z0-9]{1,8}$/.test(urlExtension)) {
			return urlExtension;
		}
	} catch(e) {}
	var mime = String(contentType || "").split(";")[0].trim().toLowerCase();
	var mimeExtensions = {
		"image/png":".png","image/jpeg":".jpg","image/jpg":".jpg","image/gif":".gif",
		"image/webp":".webp","image/svg+xml":".svg","image/x-icon":".ico",
		"application/pdf":".pdf","application/zip":".zip","application/json":".json",
		"text/html":".html","text/plain":".txt","text/css":".css",
		"application/javascript":".js","application/octet-stream":".bin"
	};
	if(mimeExtensions[mime]) { return mimeExtensions[mime]; }
	var typeInfo = $tw.config.contentTypeInfo[mime];
	if(typeInfo && typeInfo.extension) {
		return Array.isArray(typeInfo.extension) ? typeInfo.extension[0] : typeInfo.extension;
	}
	return resource.extension || ".bin";
}

function downloadHttpResource(resource,outDir,saveState,log) {
	return new Promise(function(resolve) {
		var partialAbsolute = path.join(outDir,resource.partialPath);
		var existingBytes = 0;
		try { existingBytes = fs.statSync(partialAbsolute).size; } catch(e) {}
		var headers = {
			"User-Agent":"TiddlyWiki-Offline-Reading-Package/1.0 (+self-contained export)",
			"Accept":"*/*"
		};
		if(existingBytes > 0) {
			headers.Range = "bytes=" + existingBytes + "-";
			log("Resuming " + resource.id + " from byte " + existingBytes);
		}
		resource.attempts = (resource.attempts || 0) + 1;
		resource.status = "downloading";
		saveState();

		var lib = resource.sourceUrl.indexOf("https:") === 0 ? https : http;
		var request = lib.request(resource.sourceUrl,{method:"GET",headers:headers},function(response) {
			if([301,302,303,307,308].indexOf(response.statusCode) !== -1 && response.headers.location) {
				response.resume();
				var nextUrl = new URL(response.headers.location,resource.sourceUrl).toString();
				log("Following redirect for " + resource.id + " -> " + core.safeUrl(nextUrl).url);
				resource.sourceUrl = core.safeUrl(nextUrl).url;
				resolve(downloadHttpResource(resource,outDir,saveState,log));
				return;
			}
			if(response.statusCode === 416 && existingBytes > 0) {
				try {
					var hash416 = sha256File(partialAbsolute);
					var ext416 = inferExtension(resource,response.headers["content-type"],resource.sourceUrl);
					var final416 = path.join(outDir,"files",resource.id + ext416);
					fs.renameSync(partialAbsolute,final416);
					resource.path = "files/" + resource.id + ext416;
					resource.extension = ext416;
					resource.bytes = fs.statSync(final416).size;
					resource.sha256 = hash416;
					resource.status = "complete";
					resource.error = null;
					saveState();
					resolve();
				} catch(err) {
					resource.status = "failed";
					resource.error = err.message;
					saveState();
					resolve();
				}
				return;
			}
			if(response.statusCode < 200 || response.statusCode >= 300) {
				response.resume();
				resource.status = "failed";
				resource.error = "HTTP " + response.statusCode + " for " + resource.id;
				saveState();
				log("Resource failed: " + resource.error);
				resolve();
				return;
			}
			var append = response.statusCode === 206 && existingBytes > 0;
			var extension = inferExtension(resource,response.headers["content-type"],resource.sourceUrl);
			var finalAbsolute = path.join(outDir,"files",resource.id + extension);
			resource.extension = extension;
			resource.mediaType = String(response.headers["content-type"] || "").split(";")[0].trim() || resource.mediaType;
			resource.etag = response.headers.etag || null;
			resource.lastModified = response.headers["last-modified"] || null;
			resource.status = "downloading";
			saveState();

			var writeStream = fs.createWriteStream(partialAbsolute,{flags:append ? "a" : "w"});
			var receivedBytes = append ? existingBytes : 0;
			response.on("data",function(chunk) {
				receivedBytes += chunk.length;
				resource.receivedBytes = receivedBytes;
			});
			response.on("error",function(err) {
				writeStream.destroy();
				resource.status = "failed";
				resource.error = err.message;
				saveState();
				resolve();
			});
			writeStream.on("error",function(err) {
				response.destroy();
				resource.status = "failed";
				resource.error = err.message;
				saveState();
				resolve();
			});
			writeStream.on("finish",function() {
				try {
					writeStream.close(function() {
						var digest = sha256File(partialAbsolute);
						fs.renameSync(partialAbsolute,finalAbsolute);
						resource.path = "files/" + resource.id + extension;
						resource.bytes = fs.statSync(finalAbsolute).size;
						resource.sha256 = digest;
						resource.status = "complete";
						resource.error = null;
						resource.receivedBytes = resource.bytes;
						saveState();
						log("Captured " + resource.path + " (" + resource.bytes + " bytes, sha256:" + digest.slice(0,12) + ")");
						resolve();
					});
				} catch(err) {
					resource.status = "failed";
					resource.error = err.message;
					saveState();
					resolve();
				}
			});
			response.pipe(writeStream);
		});
		request.on("error",function(err) {
			resource.status = "failed";
			resource.error = err.message;
			saveState();
			log("Resource request error: " + resource.id + " " + err.message);
			resolve();
		});
		request.setTimeout(60000,function() {
			request.destroy(new Error("resource read timeout"));
		});
		request.end();
	});
}

function downloadFileResource(resource,outDir,saveState,log,options) {
	return new Promise(function(resolve) {
		var fileUrl = new URL(resource.sourceUrl);
		var sourcePath = decodeURIComponent(fileUrl.pathname);
		if(process.platform === "win32" && /^\/[A-Za-z]:\//.test(sourcePath)) {
			sourcePath = sourcePath.slice(1);
		}
		var stat;
		try {
			stat = fs.statSync(sourcePath);
		} catch(err) {
			resource.status = "failed";
			resource.error = err.message;
			saveState();
			resolve();
			return;
		}
		var extension = path.extname(sourcePath).toLowerCase() || resource.extension || ".bin";
		resource.extension = extension;
		var extensionInfo = $tw.utils.getFileExtensionInfo ? $tw.utils.getFileExtensionInfo(extension) : $tw.config.fileExtensionInfo[extension];
		resource.mediaType = resource.mediaType || (extensionInfo && extensionInfo.type) || "application/octet-stream";
		resource.partialPath = "files/" + resource.id + ".part";
		var partialAbsolute = path.join(outDir,resource.partialPath);
		var existingBytes = 0;
		try { existingBytes = fs.statSync(partialAbsolute).size; } catch(e) {}
		if(existingBytes > stat.size) {
			fs.unlinkSync(partialAbsolute);
			existingBytes = 0;
		}
		resource.attempts = (resource.attempts || 0) + 1;
		resource.status = "downloading";
		resource.receivedBytes = existingBytes;
		if(existingBytes > 0) {
			log("Resuming file resource " + resource.id + " from byte " + existingBytes + "/" + stat.size);
		}
		saveState();

		var chunkSize = Number(options.slowChunkBytes || process.env.ORP_SLOW_CHUNK_BYTES || 65536);
		var delayMs = Number(options.slowChunkMs || process.env.ORP_SLOW_CHUNK_MS || 0);
		if(!Number.isFinite(chunkSize) || chunkSize <= 0) { chunkSize = 65536; }
		if(!Number.isFinite(delayMs) || delayMs < 0) { delayMs = 0; }
		var fd = fs.openSync(sourcePath,"r");
		var output = fs.createWriteStream(partialAbsolute,{flags:existingBytes > 0 ? "a" : "w"});
		var offset = existingBytes;
		var settled = false;
		function finish(error) {
			if(settled) { return; }
			settled = true;
			try { fs.closeSync(fd); } catch(e) {}
			if(error) {
				resource.status = "failed";
				resource.error = error.message || String(error);
				saveState();
				try { output.destroy(); } catch(e) {}
				resolve();
				return;
			}
			output.end(function() {
				try {
					var finalPath = path.join(outDir,"files",resource.id + extension);
					var digest = sha256File(partialAbsolute);
					fs.renameSync(partialAbsolute,finalPath);
					resource.path = "files/" + resource.id + extension;
					resource.bytes = stat.size;
					resource.sha256 = digest;
					resource.status = "complete";
					resource.error = null;
					resource.receivedBytes = stat.size;
					saveState();
					log("Captured file resource " + resource.path + " (" + resource.bytes + " bytes, sha256:" + digest.slice(0,12) + ")");
					resolve();
				} catch(err) {
					resource.status = "failed";
					resource.error = err.message;
					saveState();
					resolve();
				}
			});
		}
		output.on("error",finish);
		function readChunk() {
			if(offset >= stat.size) {
				finish(null);
				return;
			}
			var length = Math.min(chunkSize,stat.size - offset);
			var buffer = Buffer.allocUnsafe(length);
			fs.read(fd,buffer,0,length,offset,function(err,bytesRead) {
				if(err) { finish(err); return; }
				var chunk = buffer.subarray(0,bytesRead);
				output.write(chunk,function() {
					offset += bytesRead;
					resource.receivedBytes = offset;
					if(delayMs > 0) { setTimeout(readChunk,delayMs); }
					else { setTimeout(readChunk,0); }
				});
			});
		}
		readChunk();
	});
}

function writePlaceholderAsset(outDir) {
	var svg = '<?xml version="1.0" encoding="UTF-8"?>\n' +
		'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240" viewBox="0 0 480 240" role="img" aria-label="Omitted resource">\n' +
		'<rect width="480" height="240" rx="18" fill="#e8efff"/>\n' +
		'<rect x="24" y="24" width="432" height="192" rx="12" fill="#ffffff" stroke="#93b4f5" stroke-width="3"/>\n' +
		'<text x="240" y="112" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#1d4ed8">受限或未收录资源</text>\n' +
		'<text x="240" y="154" text-anchor="middle" font-family="sans-serif" font-size="16" fill="#667085">This placeholder is included in the reading package.</text>\n' +
		'</svg>\n';
	fs.writeFileSync(path.join(outDir,core.PLACEHOLDER_PATH),svg,"utf8");
	return {
		id:"omitted-resource",path:core.PLACEHOLDER_PATH,mediaType:"image/svg+xml",
		bytes:Buffer.byteLength(svg,"utf8"),sha256:sha256String(svg),status:"complete",sourceKind:"placeholder"
	};
}

async function exportReadingPackage(options) {
	var wiki = options.wiki;
	var outDir = options.outDir;
	var titles = options.titles;
	var log = options.log || function() {};
	if(!titles.length) {
		throw new Error("Missing title=... selection for --export-reading-package");
	}
	titles.forEach(function(title) {
		if(!wiki.tiddlerExists(title)) {
			throw new Error("Selected tiddler does not exist in current wiki: " + title);
		}
	});
	fs.mkdirSync(path.join(outDir,"files"),{recursive:true});
	var statePath = path.join(outDir,".offline-package-state.json");
	var state = options.resume ? readJsonSafe(statePath,{resources:{}}) : {resources:{}};
	state.resources = state.resources || {};

	log("Collecting actual references from: " + titles.join(", "));
	var graph = collectGraph(wiki,titles,log);
	var resources = graph.resources;
	resources.forEach(function(resource) {
		var previous = state.resources[resource.id];
		if(previous) {
			["status","path","partialPath","mediaType","extension","bytes","sha256","etag","lastModified","attempts","error","receivedBytes"].forEach(function(key) {
				if(previous[key] !== undefined && resource[key] === undefined) { resource[key] = previous[key]; }
				else if(previous[key] !== undefined && key !== "attempts") { resource[key] = previous[key]; }
			});
			resource.attempts = Math.max(resource.attempts || 0,previous.attempts || 0);
			if(previous.referencedBy) {
				resource.referencedBy = Array.from(new Set(resource.referencedBy.concat(previous.referencedBy)));
			}
		}
		state.resources[resource.id] = resource;
	});
	function saveState() {
		var resourceState = {};
		resources.forEach(function(resource) {
			var copy = Object.assign({},resource);
			delete copy.buffer;
			resourceState[resource.id] = copy;
		});
		writeJsonAtomic(statePath,{format:core.PACKAGE_FORMAT,resources:resourceState});
	}
	saveState();

	for(var i=0;i<resources.length;i++) {
		var resource = resources[i];
		if(resource.kind === "embedded") {
			if(resource.buffer) {
				fs.writeFileSync(path.join(outDir,resource.path),resource.buffer);
			} else if(resource.path && fs.existsSync(path.join(outDir,resource.path))) {
				resource.sha256 = sha256File(path.join(outDir,resource.path));
			}
			resource.status = "complete";
			saveState();
			continue;
		}
		if(resource.status === "complete" && resource.path && fs.existsSync(path.join(outDir,resource.path))) {
			try {
				resource.sha256 = sha256File(path.join(outDir,resource.path));
				resource.bytes = fs.statSync(path.join(outDir,resource.path)).size;
				log("Reusing complete resource " + resource.path);
				continue;
			} catch(e) {}
		}
		if(resource.kind === "file") {
			try {
				await downloadFileResource(resource,outDir,saveState,log,options);
			} catch(err) {
				resource.status = "failed";
				resource.error = err.message;
				saveState();
			}
			continue;
		}
		if(resource.kind === "data") {
			// Data URIs are materialized as files to keep the reader's link
			// table uniformly relative.
			var match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(resource.sourceUrl);
			if(match) {
				var mediaType = match[1] || "application/octet-stream";
				var isBase64 = Boolean(match[2]);
				var dataBuffer = isBase64 ? Buffer.from(match[3],"base64") : Buffer.from(decodeURIComponent(match[3]),"utf8");
				var ext = inferExtension({extension:null},mediaType,"data:");
				resource.mediaType = mediaType;
				resource.extension = ext;
				resource.path = "files/" + resource.id + ext;
				fs.writeFileSync(path.join(outDir,resource.path),dataBuffer);
				resource.bytes = dataBuffer.length;
				resource.sha256 = crypto.createHash("sha256").update(dataBuffer).digest("hex");
				resource.status = "complete";
				saveState();
			}
			continue;
		}
		await downloadHttpResource(resource,outDir,saveState,log);
	}

	var failedResources = resources.filter(function(resource) { return resource.status !== "complete"; });
	if(failedResources.length) {
		throw new Error("Resource download incomplete after resume/retry: " + failedResources.map(function(r) { return r.id + "(" + r.error + ")"; }).join("; "));
	}

	var placeholderAsset = writePlaceholderAsset(outDir);
	var urlMap = new Map();
	resources.forEach(function(resource) {
		if(resource.path && resource.sourceUrl) {
			urlMap.set(resource.sourceUrl,resource.path);
			var safe = core.safeUrl(resource.sourceUrl);
			if(safe.ok) { urlMap.set(safe.url,resource.path); }
		}
	});
	var includedTitles = new Set(graph.included.map(function(entry) { return entry.title; }));
	var blockedTitles = new Set(graph.blocked.map(function(entry) { return entry.title; }));

	var exportedTiddlers = [];
	graph.included.forEach(function(entry) {
		var fields = Object.assign({},entry.fields);
		if(entry.embedded) {
			fields.text = "";
			fields["_canonical_uri"] = entry.embedded.path;
		}
		if(fields["_canonical_uri"]) {
			var mappedCanonical = urlMap.get(fields["_canonical_uri"]) || urlMap.get(core.safeUrl(fields["_canonical_uri"]).url);
			if(mappedCanonical) { fields["_canonical_uri"] = mappedCanonical; }
		}
		fields.text = core.rewriteReferencesInText(fields.text || "",{
			includedTitles:includedTitles,
			blockedTitles:blockedTitles,
			urlMap:urlMap,
			noticeTitle:core.NOTICE_TITLE,
			unresolvedTitle:core.UNRESOLVED_TITLE,
			placeholderPath:core.PLACEHOLDER_PATH
		});
		// Normalize list fields through TiddlyWiki's own field modules so the
		// JSON import file has the same shape as a normal TW JSON export.
		var normalized = new $tw.Tiddler(fields).toJSON();
		exportedTiddlers.push(normalized);
	});
	exportedTiddlers.push(core.noticeTiddler(core.NOTICE_TITLE,"notice"));
	exportedTiddlers.push(core.noticeTiddler(core.UNRESOLVED_TITLE,"unresolved"));

	var packageId = "orp-" + sha256String(titles.join("\n") + "|" + graph.included.map(function(e) { return e.title; }).join(",")).slice(0,16);
	var manifestAssets = resources.map(function(resource) {
		return {
			id:resource.id,
			path:resource.path,
			mediaType:resource.mediaType || "application/octet-stream",
			extension:resource.extension,
			bytes:resource.bytes,
			sha256:resource.sha256,
			status:"complete",
			sourceKind:resource.kind,
			referencedBy:resource.referencedBy || []
		};
	}).concat([placeholderAsset]);

	var packageData = {
		format:core.PACKAGE_FORMAT,
		packageId:packageId,
		createdAt:new Date().toISOString(),
		generator:"TiddlyWiki offline-reading-package exporter",
		selectedTitles:titles,
		reader:"index.html",
		importFile:"tiddlers.json",
		tiddlers:exportedTiddlers,
		assets:manifestAssets,
		omitted:{
			blockedCount:graph.blocked.length,
			blockedReasons:countBy(graph.blocked,"reason"),
			unresolvedCount:graph.unresolved.length,
			unresolved:graph.unresolved.map(function(item) { return {title:item.title,via:item.via,reason:item.reason}; })
		},
		policy:{
			collect:"transitive references from selected tiddler text and canonical resource fields",
			exclude:["private notes","unselected drafts","credential fields/titles","unreachable external dependencies"],
			linkRule:"all package links resolve to included tiddlers or files/"
		}
	};

	var verification = core.verifyPackageData(packageData);
	if(!verification.ok) {
		throw new Error("Package self-verification failed:\n" + verification.issues.map(function(issue) { return issue.check + ": " + issue.details; }).join("\n"));
	}
	packageData.verification = {ok:true,summary:verification.summary,checks:verification.checks};

	writeJsonAtomic(path.join(outDir,"tiddlers.json"),exportedTiddlers);
	writeJsonAtomic(path.join(outDir,"manifest.json"),packageData);

	var renderWiki = new $tw.Wiki();
	exportedTiddlers.forEach(function(fields) {
		renderWiki.addTiddler(new $tw.Tiddler(fields));
	});
	var sectionsHtml = exportedTiddlers.map(function(fields) {
		var html;
		try {
			html = renderWiki.renderTiddler("text/html",fields.title,{variables:{currentTiddler:fields.title}});
		} catch(err) {
			html = '<pre class="orp-render-error">' + escapeHtml(err.stack || err.message || String(err)) + "</pre>";
		}
		var hidden = titles.indexOf(fields.title) === -1 ? " hidden" : "";
		return '<section class="orp-tiddler" data-tiddler-section data-title="' + escapeAttribute(fields.title) + '"' + hidden + ">" +
			'<h2 class="orp-section-title">' + escapeHtml(fields.title) + "</h2>" + html + "</section>";
	}).join("\n");

	var template = wiki.getTiddlerText(TEMPLATE_TITLE,"");
	var appSource = wiki.getTiddlerText(APP_TITLE,"");
	var coreSource = String(($tw.modules.titles[CORE_TITLE] && $tw.modules.titles[CORE_TITLE].definition) || wiki.getTiddlerText(CORE_TITLE,""));
	if(!template || !appSource || !coreSource) {
		throw new Error("Offline reader plugin tiddlers are missing (template/app/core)");
	}
	var packageJsonForScript = JSON.stringify(packageData).replace(/</g,"\\u003c").replace(/>/g,"\\u003e");
	var safeCoreSource = coreSource.replace(/<\/script>/gi,"<\\/script>");
	var safeAppSource = appSource.replace(/<\/script>/gi,"<\\/script>");
	var readerHtml = template
		.replace("__PACKAGE_JSON__",function() { return packageJsonForScript; })
		.replace("__READING_CORE_JS__",function() { return safeCoreSource; })
		.replace("__READER_APP_JS__",function() { return safeAppSource; })
		.replace("__SECTIONS_HTML__",function() { return sectionsHtml; });
	fs.writeFileSync(path.join(outDir,"index.html"),readerHtml,"utf8");

	var reimportEntry = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>重新导入核对</title><meta http-equiv=\"refresh\" content=\"0;url=index.html#reimport\"></head><body><p>正在打开离线阅读包的重新导入核对入口…<a href=\"index.html#reimport\">如果没有自动跳转，请点击这里</a>。</p><script>location.replace('index.html#reimport');</script></body></html>\n";
	fs.writeFileSync(path.join(outDir,"reimport.html"),reimportEntry,"utf8");

	var readme = [
		"# 自包含离线阅读包",
		"",
		"打开 `index.html` 即可阅读；`reimport.html` 是“重新导入入口”，会打开包内核对面板。",
		"",
		"- `tiddlers.json`：可直接导入 TiddlyWiki 的选中引用闭包。",
		"- `manifest.json`：包清单、资源哈希和核对结果。",
		"- `files/`：按实际引用收集的图片、文档和占位资源。",
		"- `index.html`：无外部依赖的离线阅读页。",
		"",
		"导出器使用可恢复的资源状态；中断后使用相同输出目录并加 `resume=yes` 重跑即可续传。",
		"",
		"本次导出排除了私密笔记、未选草稿、凭据字段/标题以及未被选中闭包引用的对象。",
		""
	].join("\n");
	fs.writeFileSync(path.join(outDir,"README.md"),readme,"utf8");

	// The transient resume state may contain source URLs; remove it once the
	// final package has been written and verified.
	try { fs.unlinkSync(statePath); } catch(e) {}

	return {
		outDir:outDir,
		summary:{
			packageId:packageId,
			selectedTitles:titles,
			tiddlerCount:exportedTiddlers.length,
			assetCount:manifestAssets.length,
			includedCount:graph.included.length,
			blockedCount:graph.blocked.length,
			unresolvedCount:graph.unresolved.length,
			verification:verification.summary,
			files:["index.html","reimport.html","tiddlers.json","manifest.json","README.md","files/"]
		}
	};
}
